import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { owned, parse, type Resource } from '../src/inventory-pool.js'
import { privateIp } from '../src/admission-policy.js'
const file = (name: string) =>
  readFileSync('scripts/k3s/fixtures/' + name + '.json', 'utf8').replaceAll('\r\n', '\n')
const snapshot = () => parse(file('route-preflight'))
const uidLabel = 'games.astroneer-cluster.github.io/registration-uid'
function check(data: Resource) {
  const { registration, inventory, workload, game, checker, origin, slices } = data
  expect(inventory.data).toEqual({ 'reservations.json': file('reservations-v2') })
  const slot = owned(parse(inventory.data['reservations.json']), registration)
  const server = slot.owner.serverId
  const labels = {
    'app.kubernetes.io/name': 'astroneer-game',
    'app.kubernetes.io/instance': server,
    [uidLabel]: slot.owner.uid,
  }
  expect([slot.ipv4, slot.port]).toEqual(['192.0.2.3', 35769])
  const resources = {
    registration: ['AstroneerServer', server],
    inventory: ['ConfigMap', 'astro-route-reservations'],
    workload: ['StatefulSet', server],
    game: ['Service', server + '-game'],
    checker: ['Service', server + '-checker'],
    origin: ['Service', slot.originService],
  }
  expect(Object.keys(data).sort()).toEqual([...Object.keys(resources), 'slices'].sort())
  for (const [key, [kind, name]] of Object.entries(resources)) {
    const obj = data[key],
      meta = obj.metadata
    expect(obj.kind).toBe(kind)
    expect(meta.name).toBe(name)
    expect(meta.namespace).toBe(key === 'origin' ? 'astro-router' : 'astro-servers')
    expect(meta.uid && meta.resourceVersion).toBeTruthy()
    expect(meta).not.toHaveProperty('deletionTimestamp')
    if (['workload', 'game', 'checker'].includes(key)) expect(meta.labels).toEqual(labels)
  }
  const accepted = parse(file('registration'))
  expect(registration.spec).toEqual(accepted.spec)
  expect(registration.status).toMatchObject({
    state: 'running',
    stage: 'install_route',
    resourcesPrepared: true,
    externalJoin: 'unverified',
    routeRevision: 'sha256:58996174fa49988129b2eea84abb7183d2a5d6d31a5da8612d04ed2473145c8a',
  })
  expect(registration.status).not.toHaveProperty('errorCode')
  expect(Date.parse(registration.status.deadline)).toBeGreaterThan(Date.parse(accepted.spec.acceptedAt))
  const spec = workload.spec
  expect(spec.selector).toEqual({ matchLabels: labels })
  expect(spec.template.metadata.labels).toEqual(labels)
  expect(spec.serviceName).toBe(server + '-pods')
  expect(spec.replicas).toBe(0)
  expect(spec.persistentVolumeClaimRetentionPolicy).toEqual({ whenDeleted: 'Retain', whenScaled: 'Retain' })
  expect(spec.volumeClaimTemplates.map((c: Resource) => c.metadata)).toEqual([{ name: 'saved', labels }])
  const pod = spec.template.spec
  expect(pod.serviceAccountName).toBe('astro-game')
  expect(pod.automountServiceAccountToken).toBe(false)
  expect(pod.containers.map((c: Resource) => c.name)).toEqual(['game', 'checker'])
  expect(pod.containers[0].ports).toEqual([
    { name: 'game', protocol: 'UDP', containerPort: slot.gamePodPort },
  ])
  expect(pod.containers[1].env).toEqual([{ name: 'CHECKER_SERVER_ID', value: server }])
  const ports = [
    { name: 'health', port: 8443 },
    { name: 'management', port: 8444 },
  ]
  expect(pod.containers[1].ports).toEqual(
    ports.map(({ name, port }) => ({ name, protocol: 'TCP', containerPort: port })),
  )
  for (const svc of [game, checker, origin]) {
    expect(svc.spec.type).toBe('ClusterIP')
    expect(privateIp(svc.spec.clusterIP)).toBe(true)
    expect(svc.spec).not.toHaveProperty('externalIPs')
    expect(svc.spec).not.toHaveProperty('externalName')
    expect(svc.spec.selector).toEqual(
      svc === origin ? { 'app.kubernetes.io/name': 'astro-router-relay' } : labels,
    )
  }
  expect(game.spec.publishNotReadyAddresses).toBe(true)
  expect(game.spec.ports).toEqual([
    { name: 'game', port: slot.gameServicePort, protocol: 'UDP', targetPort: 'game' },
  ])
  expect(checker.spec.ports).toEqual(ports.map((p) => ({ ...p, protocol: 'TCP', targetPort: p.name })))
  expect(origin.spec.publishNotReadyAddresses ?? false).toBe(false)
  expect(origin.spec.ports).toEqual([
    { name: 'game', port: slot.originServicePort, protocol: 'UDP', targetPort: slot.listenerPort },
  ])
  expect(slices).toMatchObject({ apiVersion: 'discovery.k8s.io/v1', kind: 'EndpointSliceList' })
  expect(slices.metadata.resourceVersion).toBeTruthy()
  expect(slices.metadata.continue).toBeFalsy()
  expect(slices.items.length).toBeGreaterThan(0)
  for (const slice of slices.items) {
    expect(slice.kind).toBe('EndpointSlice')
    expect(slice.addressType).toBe('IPv4')
    expect(slice.ports).toEqual([{ name: 'game', protocol: 'UDP', port: slot.listenerPort }])
    const meta = slice.metadata
    expect(meta.namespace).toBe('astro-router')
    expect(meta.labels).toMatchObject({
      'kubernetes.io/service-name': slot.originService,
      'endpointslice.kubernetes.io/managed-by': 'endpointslice-controller.k8s.io',
    })
    expect(meta.name && meta.uid && meta.resourceVersion).toBeTruthy()
    expect(meta.ownerReferences).toEqual([
      {
        controller: true,
        kind: 'Service',
        apiVersion: 'v1',
        name: slot.originService,
        uid: origin.metadata.uid,
      },
    ])
    expect(slice.endpoints.length).toBeGreaterThan(0)
    for (const endpoint of slice.endpoints) {
      expect(endpoint.addresses).toHaveLength(1)
      expect(privateIp(endpoint.addresses[0])).toBe(true)
      expect(endpoint.conditions).toMatchObject({ ready: true, terminating: false })
      expect(endpoint.targetRef).toMatchObject({ kind: 'Pod', namespace: 'astro-router' })
      expect(endpoint.targetRef.name && endpoint.targetRef.uid).toBeTruthy()
    }
  }
}

it('binds all seven preflight reads to the same prepared workload, relay and ready endpoint', () =>
  check(snapshot()))
it.each([
  ['registration.status.stage', 'prepare_resources'],
  ['registration.status.resourcesPrepared', false],
  ['registration.status.routeRevision', 'previous'],
  ['workload.spec.selector.matchLabels', 'other'],
  ['game.spec.ports.0.targetPort', 8777],
  ['checker.spec.type', 'NodePort'],
  ['origin.spec.ports.0.targetPort', 18777],
  ['slices.items.0.metadata.ownerReferences.0.uid', 'stale'],
  ['slices.items.0.endpoints.0.conditions.ready', false],
])('rejects drift at %s', (path, value) => {
  const data = snapshot()
  const parts = path.split('.')
  const last = parts.pop()!
  const parent = parts.reduce((obj, key) => obj[key], data)
  if (last === 'matchLabels') parent[last][uidLabel] = value
  else parent[last] = value
  expect(() => check(data)).toThrow()
})
