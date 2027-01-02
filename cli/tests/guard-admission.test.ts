import { it, expect } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseAllDocuments } from 'yaml'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { install } from '../src/deploy.js'
import { parse } from 'yaml'
import {
  API,
  CONTROL,
  ISSUER,
  admit,
  render,
  approvedOrigin,
  checkCertificate,
} from '../../deploy/k3s/base/provisioning/admission-policy.ts'

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const fixture = (name: string) => json('scripts/k3s/fixtures/' + name + '.json')
const profile = (name: string) => 'deploy/k3s/overlays/' + name + '-provisioning'
const playit = profile('single-node-playit')
const cm = (pool: any) => ({ metadata: {}, data: { 'reservations.json': JSON.stringify(pool) } })
function setup(name = 'single-node-playit', root = '.') {
  const path = join(root, profile(name))
  const pool = fixture(name.endsWith('playit') ? 'reservations-v2' : 'reservations')
  const registration = fixture('first-start').registration
  const template = json(path + '/template.json'),
    origins = json(path.replace('multi-node-direct', 'single-node-direct') + '/origins.json')
  registration.spec.templateRevision = template.revision
  Object.assign(registration.status, {
    stage: 'prepare_resources',
    resourcesPrepared: false,
    deadline: '2099-01-01T00:00:00Z',
  })
  if (pool.version === 1)
    Object.assign(registration.status, {
      endpoint: { ipv4: '192.0.2.3', port: 8777 },
      routeRevision: 'sha256:4f869d4f472e11047c633097472045c06dc51379a006ed8e6d6c83abffbf7171',
    })
  const slot = pool.slots[2]
  const expected = render(template, registration, slot)
  const parent = structuredClone(expected.at(-1))
  parent.metadata.uid = 'live-workload'
  const get = async (p: string) =>
    p.includes('statefulsets') ? parent : p.includes('configmaps') ? cm(pool) : registration
  const admitAs = (actor: string, obj: any, extra = {}) =>
    admit(
      {
        operation: 'CREATE',
        namespace: 'astro-servers',
        userInfo: { username: actor },
        object: obj,
        ...extra,
      },
      template,
      origins,
      get,
    )
  return { path, pool, slot, registration, template, origins, expected, parent, admitAs }
}

it('stages game-only requests with an immutable matching admission revision', async () => {
  const home = mkdtempSync(join(tmpdir(), 'requests-'))
  try {
    const options = { gameCpu: '500m', gameMemory: '1Gi' }
    const { path } = install(home, options)
    const expected = { requests: { cpu: '500m', memory: '1Gi' } }
    const pod = parse(readFileSync(join(path, 'deploy/k3s/base/game-pod.yaml'), 'utf8')).spec.template.spec
    expect(pod.containers.find((item: any) => item.name === 'game').resources).toEqual(expected)
    expect(pod.containers.find((item: any) => item.name === 'checker').resources).toBeUndefined()
    for (const profileName of ['single-node-playit', 'single-node-direct', 'multi-node-direct']) {
      const site = setup(profileName, path)
      const approved = site.expected.at(-1)
      const game = approved.spec.template.spec.containers.find((item: any) => item.name === 'game')
      expect(game.resources).toEqual(expected)
      expect(site.template.revision).not.toBe(setup(profileName).template.revision)
      expect(json(site.path + '/config.json').provisioning.template_revision).toBe(site.template.revision)
      await site.admitAs(API, approved)
      game.resources.requests.cpu = '750m'
      await expect(site.admitAs(API, approved)).rejects.toThrow()
    }
    expect(install(home, options).created).toBe(false)
    expect(() => install(home, { gameCpu: '250m' })).toThrow()
    expect(() => install(home, { gameCpu: '500m\nlimits: {}' })).toThrow()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it.each([
  ['single-node-playit', 'playit-v2'],
  ['single-node-direct', 'direct-v1-single'],
  ['multi-node-direct', 'direct-v1-multi'],
])('admits only the approved Rust game and initializer for %s', async (name, revision) => {
  const { parent, expected, template, registration, slot, admitAs } = setup(name)
  expect(template.revision).toBe(revision + '-5')
  const image =
    'ghcr.io/astroneer-cluster/astroneer-game-server@' +
    json('cli/updates.json').images['astroneer-game-server']['0.1.1']
  expect(expected).toHaveLength(5)
  for (const obj of expected) await admitAs(API, obj)
  expect(expected[0].data).toEqual({ PUBLIC_IP: slot.ipv4, SERVER_PORT: String(slot.port) })
  expect(expected[2].spec.ports).toEqual([
    { name: 'game', protocol: 'UDP', port: slot.gameServicePort, targetPort: 'game' },
  ])
  expect(parent.spec.replicas).toBe(0)
  expect(parent.spec.volumeClaimTemplates[0].metadata.labels).toEqual(expected[2].spec.selector)
  expect(parent.spec.persistentVolumeClaimRetentionPolicy).toEqual({
    whenDeleted: 'Retain',
    whenScaled: 'Retain',
  })
  const pod = parent.spec.template.spec
  expect(pod.terminationGracePeriodSeconds).toBe(120)
  expect(pod.shareProcessNamespace).toBeFalsy()
  expect(pod.initContainers.map((c: any) => c.name)).toEqual(['initialize-storage', 'configure-game'])
  const init = pod.initContainers[1]
  expect(init).toMatchObject({
    image,
    command: ['/usr/local/bin/astro-game-launcher'],
    args: [
      'configure',
      '--config-dir',
      '/saved/Config/WindowsServer',
      '--public-ip',
      '$(PUBLIC_IP)',
      '--public-port',
      '$(SERVER_PORT)',
      '--initialize-rcon',
    ],
    env: ['PUBLIC_IP', 'SERVER_PORT'].map((key) => ({
      name: key,
      valueFrom: { configMapKeyRef: { key, name: expected[0].metadata.name } },
    })),
    securityContext: { runAsUser: 1000, runAsNonRoot: true, readOnlyRootFilesystem: true },
    volumeMounts: [{ name: 'saved', mountPath: '/saved', subPath: 'world' }],
  })
  const [game, checker] = pod.containers
  expect(game).toMatchObject({
    name: 'game',
    image,
    ports: [{ name: 'game', protocol: 'UDP', containerPort: slot.port }],
    volumeMounts: [{ name: 'saved', mountPath: '/astrotux/AstroneerServer/Astro/Saved', subPath: 'world' }],
  })
  for (const key of ['command', 'args', 'env', 'lifecycle']) expect(game).not.toHaveProperty(key)
  expect(JSON.stringify(pod)).not.toMatch(/game-stop|playit-game-config/)
  for (const change of [
    { hostNetwork: true },
    { serviceAccountName: 'default' },
    { volumes: [{ name: 'bad', hostPath: { path: '/' } }] },
    { containers: [{ ...game, image: 'untrusted' }, checker] },
    { containers: [{ ...game, command: ['/entrypoint.sh'] }, checker] },
    { containers: [{ ...game, lifecycle: { preStop: { exec: { command: ['true'] } } } }, checker] },
    { initContainers: [pod.initContainers[0], { ...init, image: 'untrusted' }] },
    { initContainers: [pod.initContainers[0], { ...init, args: ['serve'] }] },
  ]) {
    const current = structuredClone(parent)
    Object.assign(current.spec.template.spec, change)
    await expect(admitAs(API, current)).rejects.toThrow()
  }
  registration.spec.templateRevision = revision + '-4'
  await expect(admitAs(API, parent)).rejects.toThrow()
})
it('gates issuer marker on active registration, immutable payload, DNS and expiry', async () => {
  const { registration, admitAs } = setup()
  const uid = registration.metadata.uid
  const marker = {
    kind: 'ConfigMap',
    immutable: true,
    metadata: {
      name: 'contract-test-checker-ready',
      labels: { 'games.astroneer-cluster.github.io/registration-uid': uid },
    },
    data: {
      registrationUid: uid,
      secretName: 'contract-test-checker-health-tls',
      dnsName: 'contract-test-checker.astro-servers.svc',
      notAfter: '2099-01-01T00:00:00Z',
    },
  }
  await admitAs(ISSUER, marker)
  for (const field of Object.keys(marker.data)) {
    expect(() =>
      checkCertificate({ ...marker, data: { ...marker.data, [field]: 'unapproved' } }, registration),
    ).toThrow()
  }
  registration.status.deadline = '2000-01-01T00:00:00Z'
  await expect(admitAs(ISSUER, marker)).rejects.toThrow()
})
it.each(['single-node-playit', 'single-node-direct'])(
  'permits one approved %s assignment with no owner release or metadata edits',
  async (name) => {
    const { registration, pool, slot, admitAs, origins } = setup(name)
    registration.status.stage = 'reserve_endpoint'
    const after = cm(pool)
    delete slot.owner
    const before = cm(pool)
    const update = (oldObject: any, obj: any) =>
      admitAs(API, obj, { operation: 'UPDATE', name: 'astro-route-reservations', oldObject })
    const obj = { ...after, kind: 'ConfigMap' }
    await update(before, obj)
    await expect(update(after, { ...before, kind: 'ConfigMap' })).rejects.toThrow()
    await expect(update(before, { ...obj, metadata: { labels: { x: 'bad' } } })).rejects.toThrow()
    await expect(update(before, { ...obj, data: { ...obj.data, extra: 'bad' } })).rejects.toThrow()
    await expect(
      update(before, { ...obj, ...cm(fixture(pool.version === 1 ? 'reservations-v2' : 'reservations')) }),
    ).rejects.toThrow()
    const origin = origins[0]
    for (const change of [
      { direct_ipv4: '192.0.2.4' },
      { port: 8778 },
      { slot_id: 'other' },
      { service: 'malformed/name' },
      { unknown: true },
    ]) {
      expect(() => approvedOrigin(slot, [{ ...origin, ...change }])).toThrow()
    }
    expect(() => approvedOrigin(slot, [origin, origin])).toThrow()
    if (pool.version === 1)
      for (const ipv4 of ['0.0.0.0', '127.0.0.1', '224.0.0.1', '255.255.255.255'])
        expect(() => approvedOrigin({ ...slot, ipv4 }, [{ ...origin, direct_ipv4: ipv4 }])).toThrow()
  },
)
it.each([
  ['single', 'local-path'],
  ['multi', 'astro-worlds'],
])('preserves %s Direct port mapping and storage', (topology, storage) => {
  const { parent, expected, template } = setup(topology + '-node-direct')
  const baseline = json(playit + '/template.json')
  baseline.revision = 'direct-v1-' + topology + '-5'
  baseline.resources[2].spec.ports[0].port = '$' + '{GAME_SERVICE_PORT}'
  baseline.resources.at(-1).spec.volumeClaimTemplates[0].spec.storageClassName = storage
  expect(template).toEqual(baseline)
  const [settings, , game, checker] = expected
  expect(settings.data).toEqual({ PUBLIC_IP: '192.0.2.3', SERVER_PORT: '8777' })
  expect(game.spec.ports).toEqual([{ name: 'game', protocol: 'UDP', port: 8778, targetPort: 'game' }])
  expect(game.spec.publishNotReadyAddresses).toBe(true)
  expect(checker.spec.ports.map((p: any) => p.port)).toEqual([8443, 8444])
  expect(parent.spec.replicas).toBe(0)
  expect(parent.spec.template.spec.containers[0].ports[0].containerPort).toBe(8777)
})
it.each(['single-node-playit', 'single-node-direct', 'multi-node-direct'])(
  'checks the live %s workload before scaling and denies CSI scale-up without fencing',
  async (name) => {
    const { registration, parent, admitAs, template } = setup(name)
    Object.assign(registration.status, { stage: 'start_server', resourcesPrepared: true })
    const scale = (replicas: number) =>
      admitAs(
        CONTROL,
        { kind: 'Scale', spec: { replicas } },
        {
          operation: 'UPDATE',
          name: 'contract-test',
          subResource: 'scale',
          oldObject: { metadata: { uid: 'live-workload' } },
        },
      )
    await scale(0)
    if (name.startsWith('single')) await scale(1)
    else await expect(scale(1)).rejects.toThrow()
    await expect(scale(2)).rejects.toThrow()
    registration.spec.templateRevision = template.revision.replace(/-5$/, '-4')
    await expect(scale(0)).rejects.toThrow()
    registration.spec.templateRevision = template.revision
    registration.status.state = 'failed'
    await expect(scale(0)).rejects.toThrow()
    registration.status.state = 'succeeded'
    await scale(0)
    parent.spec.template.spec.initContainers[1].image = 'untrusted'
    await expect(scale(0)).rejects.toThrow()
  },
)
it.each(['single-node-playit', 'single-node-direct', 'multi-node-direct'])(
  'keeps %s provisioning disabled by default',
  (name) => {
    const path = profile(name),
      config = json(path + '/config.json').provisioning
    for (const key of ['allow_new_registrations', 'reserve_endpoints', 'reconcile_servers'])
      expect(config[key]).toBe(false)
    for (const key of ['direct_slots', 'playit_slots']) expect(config[key] ?? []).toEqual([])
    expect(config.template_revision).toBe(json(path + '/template.json').revision)
    for (const name of ['relay', 'control'])
      expect(readFileSync('deploy/k3s/base/provisioning/' + name + '.yaml', 'utf8')).toContain(
        'ROUTER_DYNAMIC_ROUTES_ENABLED, value: "false"',
      )
  },
)
it.skipIf(spawnSync('kubectl', ['version', '--client']).status !== 0).each([
  ['single-node-direct', 'local-path'],
  ['multi-node-direct', 'astro-worlds'],
  ['single-node-playit', 'local-path'],
])('renders %s with immutable guard templates and private origins', (profileName, storage) => {
  const { pool, path, template } = setup(profileName)
  const rendered = execFileSync('kubectl', ['kustomize', path], { encoding: 'utf8' })
  const objects = parseAllDocuments(rendered).map((d) => d.toJS())
  const find = (kind: string, name: string) =>
    objects.find((o) => o.kind === kind && o.metadata.name === name)
  const isPlayit = pool.version === 2
  expect(Boolean(find('Deployment', 'playit-agent'))).toBe(isPlayit)
  const pod = find('Deployment', 'astro-admission').spec.template.spec
  const bundle = pod.volumes.find((v: any) => v.name === 'provisioning').configMap.name
  const guard = pod.volumes.find((v: any) => v.name === 'guard').configMap.name
  expect(find('ConfigMap', guard).immutable).toBe(true)
  expect(Object.keys(find('ConfigMap', guard).data).sort()).toEqual([
    'admission-policy.ts',
    'admission.ts',
    'inventory.ts',
  ])
  expect(pod.containers[0].command).toEqual(['node', '/guard/admission.ts'])
  const config = find('ConfigMap', bundle)
  expect(config.immutable).toBe(true)
  expect(config.data['template.json']).toBe(
    readFileSync(path + '/template.json', 'utf8').replaceAll('\r\n', '\n'),
  )
  const origins = JSON.parse(config.data['origins.json'])
  const api = find('Deployment', 'astro-api').spec.template.spec
  const apiConfig = api.volumes.find((v: any) => v.name === 'config').configMap.name
  const provisioning = JSON.parse(find('ConfigMap', apiConfig).data['config.json']).provisioning
  expect(provisioning.template_revision).toBe(template.revision)
  const policy = find('NetworkPolicy', isPlayit ? 'relay-from-playit' : 'relay-from-game-ingress').spec
    .ingress[0]
  for (const slot of pool.slots.slice(2)) {
    approvedOrigin(slot, origins)
    const spec = find('Service', slot.id + '-relay').spec
    expect(spec.type).toBe('ClusterIP')
    expect(spec.ports).toEqual([
      { name: 'game', protocol: 'UDP', port: slot.port, targetPort: slot.listenerPort },
    ])
    expect(policy.ports).toContainEqual({ protocol: 'UDP', port: slot.listenerPort })
  }
  for (const name of ['factory', 'second'])
    expect(find('StatefulSet', name).spec.volumeClaimTemplates[0].spec.storageClassName).toBe(storage)
  for (const name of ['astro-api', 'astro-router-control', 'astro-router-relay']) {
    const spec = find('Deployment', name).spec
    if (profileName === 'multi-node-direct') expect(spec.replicas).toBe(0)
    if (name !== 'astro-router-relay')
      expect(spec.template.spec.volumes).toContainEqual({ name: 'provisioning', configMap: { name: bundle } })
  }
})
