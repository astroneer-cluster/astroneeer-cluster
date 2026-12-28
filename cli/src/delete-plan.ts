import { isDeepStrictEqual as equal } from 'node:util'
import { join } from 'node:path'
import { serverId } from './contract.js'
import { installer } from './delete-install.js'
import {
  app,
  games,
  group,
  identity,
  lock,
  management,
  registrations,
  requireSafe as ensure,
  router,
  sameVersion,
  type Kube,
} from './delete-kube.js'
import { INVENTORY, owned, parse, type Resource } from './inventory-pool.js'
import { messages } from './messages/index.js'
import { current, privateFile } from './profile.js'
import { cluster, folderOf } from './world-pod.js'
import { guests, usable, type Ports } from './world-server.js'

const uidLabel = group + '/registration-uid'
const roleType = 'roles.rbac.authorization.k8s.io'
function withoutServer(
  role: Resource,
  ids: string[],
  server: string,
  resources: string[],
  configPrefix = 'astro-router-state-',
) {
  const updated = structuredClone(role)
  ensure(updated.rules.length === resources.length)
  for (const resource of resources) {
    const rule = only<Resource>(updated.rules.filter((r: Resource) => equal(r.resources, [resource])))
    const name = (id: string) =>
      resource === 'pods' ? id + '-0' : resource === 'configmaps' ? configPrefix + id : id
    ensure(equal([...rule.resourceNames].sort(), ids.map(name).sort()))
    rule.resourceNames = rule.resourceNames.filter((n: string) => n !== name(server))
  }
  // An empty resourceNames list grants access to every name. Remove the entire rule instead.
  updated.rules = updated.rules.filter((rule: Resource) => rule.resourceNames.length)
  return updated
}
function contains(labels: Resource, expected: Resource) {
  return Object.keys(expected).every((key) => labels?.[key] === expected[key])
}
function only<T>(items: T[]) {
  ensure(items.length === 1)
  return items[0]
}
function json(cm: Resource, key: string) {
  try {
    return parse(cm.data[key])
  } catch {
    throw Error(messages.deletion.unsafe)
  }
}
function lifecycle(state: Resource, id: string) {
  ensure(
    state.server_id === id &&
      ['automatic', 'running', 'stopped', 'maintenance'].includes(state.intent) &&
      Array.isArray(state.operations) &&
      state.operations.every(
        ({ operation }: Resource) =>
          operation.server_id === id && ['succeeded', 'failed', 'interrupted'].includes(operation.state),
      ),
  )
}

export type Plan = Awaited<ReturnType<typeof inspect>>
export async function inspect(home: string, server: string, k: Kube) {
  const journal = 'astroctl-retired-' + server
  for (const name of [lock, journal])
    if (await k.get(router, 'configmaps', name, true)) throw Error(messages.deletion.pending(name))
  const deployments: Resource[] = []
  for (const name of management) {
    const d = await k.get(router, 'deployments.apps', name)
    ensure(
      equal(d.spec.selector.matchLabels, { [app]: name }) &&
        Number.isInteger(d.spec.replicas) &&
        d.spec.replicas > 0,
    )
    deployments.push(d)
  }
  function mount(i: number, name: string) {
    const items: Resource[] = deployments[i].spec.template.spec.volumes
    return only(items.filter((v) => v.name === name)).configMap.name
  }
  const registryName = mount(1, 'registry'),
    apiName = mount(0, 'config')
  ensure(
    registryName === mount(2, 'registry') &&
      /^astro-router-registry(-[a-z0-9]+)?$/.test(registryName) &&
      /^astro-api-config(-[a-z0-9]+)?$/.test(apiName),
  )
  const registry = await k.get(router, 'configmaps', registryName)
  const api = await k.get(router, 'configmaps', apiName)
  ensure(!registry.immutable && !api.immutable)
  const routes = json(registry, 'registry.json')
  const config = json(api, 'config.json')
  ensure(
    Array.isArray(config.callers) &&
      config.callers.every((c: Resource) => c.permissions && typeof c.permissions === 'object'),
  )
  const ids = routes.servers.map((r: Resource) => serverId(r.server_id))
  ensure(
    new Set(ids).size === ids.length &&
      equal([...ids].sort(), config.servers.map((v: Resource) => v.id).sort()),
  )
  const dynamic = !ids.includes(server)
  const roles: Resource[] = []
  const resources: { type: string; obj: Resource }[] = []
  async function track(type: string, name: string, ns = games) {
    const obj = await k.get(ns, type, name)
    ensure(!obj.metadata.ownerReferences?.length)
    resources.push({ type, obj })
    return obj
  }
  const sts = await track('statefulsets.apps', server)
  const claim = await track('persistentvolumeclaims', folderOf(server))
  const volume = await track('persistentvolumes', claim.spec.volumeName, '')
  const ref = volume.spec.claimRef
  ensure(
    ref.uid === claim.metadata.uid &&
      ref.name === claim.metadata.name &&
      ref.namespace === games &&
      volume.status.phase === 'Bound' &&
      claim.status.phase === 'Bound' &&
      typeof claim.spec.storageClassName === 'string' &&
      claim.spec.storageClassName &&
      volume.spec.storageClassName === claim.spec.storageClassName &&
      ['Delete', 'Retain'].includes(volume.spec.persistentVolumeReclaimPolicy) &&
      equal(claim.spec.accessModes, ['ReadWriteOnce']) &&
      !claim.spec.dataSource &&
      !claim.spec.dataSourceRef,
  )
  const spec = sts.spec
  const template = only<Resource>(spec.volumeClaimTemplates)
  ensure(
    spec.serviceName === server + '-pods' &&
      template.metadata.name === 'saved' &&
      (spec.persistentVolumeClaimRetentionPolicy?.whenDeleted ?? 'Retain') === 'Retain' &&
      (spec.persistentVolumeClaimRetentionPolicy?.whenScaled ?? 'Retain') === 'Retain' &&
      (!template.spec.storageClassName || template.spec.storageClassName === claim.spec.storageClassName) &&
      equal(template.spec.accessModes, ['ReadWriteOnce']) &&
      !spec.selector.matchExpressions?.length,
  )
  const selector: Resource = { [app]: 'astroneer-game', 'app.kubernetes.io/instance': server }
  const inventory = await k.get(games, 'configmaps', INVENTORY, true)
  let registration: Resource | undefined
  let endpoint: string, gamePort: number, slotId: string | undefined
  let install: (() => void) | undefined, origin: Resource | undefined, port: Resource | undefined
  let state: Resource
  let acl: Resource | undefined
  if (dynamic) {
    ensure(inventory && !inventory.metadata.deletionTimestamp && config.provisioning)
    await k.supportsRetirement(deployments[1])
    resources.push({ type: 'configmaps', obj: inventory })
    registration = await track(registrations, server)
    const { metadata, status } = registration
    ensure(
      registration.apiVersion === group + '/v1alpha1' &&
        !metadata.finalizers?.length &&
        status?.state === 'succeeded' &&
        status.stage === 'start_server' &&
        status.resourcesPrepared === true,
    )
    const slot = owned(json(inventory, 'reservations.json'), registration)
    slotId = slot.id
    endpoint = slot.ipv4 + ':' + slot.port
    gamePort = slot.gameServicePort
    selector[uidLabel] = metadata.uid
    state = await track('configmaps', 'astro-router-slot-state-' + slot.id, router)
    const saved = json(state, 'state.json')
    ensure(
      saved.pvc_uid === claim.metadata.uid &&
        equal(saved.binding, {
          registration_uid: metadata.uid,
          route_revision: status.routeRevision,
          api_operation_id: registration.spec.operationId,
          statefulset_uid: sts.metadata.uid,
        }),
    )
    lifecycle(saved.lifecycle, server)
    const settings = await track('configmaps', server + '-config')
    const ready = await track('configmaps', server + '-checker-ready')
    ensure(
      ready.immutable &&
        ready.metadata.labels?.[uidLabel] === metadata.uid &&
        ready.data.registrationUid === metadata.uid &&
        ready.data.secretName === server + '-checker-health-tls' &&
        settings.immutable &&
        [settings, sts, template].every((obj) => contains(obj.metadata.labels, selector)),
    )
  } else {
    // A provisioning overlay with legacy reservations has a different static inventory.
    ensure(!inventory && !config.provisioning)
    const route = routes.servers.find((r: Resource) => r.server_id === server)
    if (route.ip_acl_path === 'managed') {
      const managed = routes.servers.filter((r: Resource) => r.ip_acl_path === 'managed')
      const grants = await track(roleType, 'astro-router-acl', router)
      ensure(equal(grants.rules?.[0]?.verbs, ['get', 'update']))
      roles.push(
        withoutServer(
          grants,
          managed.map((r: Resource) => r.server_id),
          server,
          ['configmaps'],
          'astro-router-acl-',
        ),
      )
      acl = await track('configmaps', 'astro-router-acl-' + server, router)
      const policy = json(acl, 'acl.json')
      const saved = privateFile(join(home, 'setup/acl.env'), 65536).split('\n')
      const setting = (key: string) =>
        only(saved.filter((line) => line.startsWith(key + '_' + server + '='))).split('=')[1]
      ensure(
        !acl.immutable &&
          setting('PATH') === 'managed' &&
          setting('NEW') === 'no' &&
          setting('PORT') === String(route.listener_port) &&
          setting('BINDING') === policy.binding_id &&
          /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(policy.binding_id) &&
          policy.binding_id === route.ip_acl_binding_id &&
          policy.server_id === server &&
          policy.listener_port === route.listener_port,
      )
    }
    gamePort = route.game_service_port
    endpoint = route.endpoint
    install = installer(home, server, routes.servers)
    roles.push(
      withoutServer(await track(roleType, 'astro-router-workload-access'), ids, server, [
        'statefulsets',
        'statefulsets/scale',
        'pods',
      ]),
      withoutServer(await track(roleType, 'astro-router-state', router), ids, server, ['configmaps']),
    )
    state = await track('configmaps', 'astro-router-state-' + server, router)
    lifecycle(json(state, 'state.json'), server)
    const matches = (await k.list(router, 'services')).filter(
      (s) =>
        equal(s.spec.selector, { [app]: management[2] }) &&
        s.spec.ports?.some(
          (p: Resource) => p.protocol === 'UDP' && p.port === route.listener_port && p.targetPort === server,
        ),
    )
    origin = await track('services', only(matches).metadata.name, router)
    ensure(
      origin.metadata.name.endsWith('-relay') &&
        origin.spec.type === 'ClusterIP' &&
        equal(origin.spec.selector, { [app]: management[2] }),
    )
    port = only<Resource>(origin.spec.ports.filter((p: Resource) => p.targetPort === server))
    ensure(port.protocol === 'UDP' && port.port === route.listener_port)
    const relay = only<Resource>(
      deployments[2].spec.template.spec.containers.filter((c: Resource) => c.name === 'relay'),
    )
    const listener = only<Resource>(relay.ports.filter((p: Resource) => p.name === server))
    ensure(listener.protocol === 'UDP' && listener.containerPort === route.listener_port)
  }
  ensure(
    equal(selector, spec.selector.matchLabels) &&
      contains(spec.template.metadata.labels, selector) &&
      contains(claim.metadata.labels, selector) &&
      claim.metadata.labels[uidLabel] === selector[uidLabel] &&
      sts.metadata.labels?.[uidLabel] === selector[uidLabel],
  )
  const services: Resource[] = []
  for (const suffix of ['pods', 'game', 'checker']) {
    const svc = await track('services', server + '-' + suffix)
    ensure(
      svc.spec.type === 'ClusterIP' &&
        equal(svc.spec.selector, selector) &&
        (!dynamic || contains(svc.metadata.labels, selector)) &&
        (suffix !== 'pods' || svc.spec.clusterIP === 'None'),
    )
    if (suffix === 'game')
      ensure(
        svc.spec.ports.some(
          (p: Resource) => p.port === gamePort && p.protocol === 'UDP' && p.targetPort === 'game',
        ),
      )
    services.push(svc)
  }
  resources.push({ type: 'configmaps', obj: registry }, { type: 'configmaps', obj: api })
  return {
    journal,
    server,
    dynamic,
    endpoint,
    slotId,
    deployments,
    resources,
    sts,
    claim,
    volume,
    registration,
    acl,
    state,
    registry,
    routes,
    api,
    config,
    install,
    origin,
    port,
    services,
    roles,
    last: !dynamic && ids.length === 1,
  }
}

export function receipt(plan: Plan) {
  return {
    server: plan.server,
    endpoint: plan.endpoint,
    slot: plan.slotId,
    routeRevision: plan.registration?.status.routeRevision,
    aclBinding: plan.acl && json(plan.acl, 'acl.json').binding_id,
    replicas: plan.deployments.map((d) => ({
      name: d.metadata.name,
      uid: d.metadata.uid,
      replicas: d.spec.replicas,
    })),
    resources: plan.resources.map(({ type, obj }) => ({
      type,
      name: obj.metadata.name,
      namespace: obj.metadata.namespace,
      ...identity(obj),
    })),
  }
}

// A stop can update the workload and lifecycle record. It must never change their identities.
export async function recheck(k: Kube, plan: Plan, stopping = false) {
  for (const { type, obj } of plan.resources) {
    const live = await k.get(obj.metadata.namespace ?? '', type, obj.metadata.name)
    if (obj === plan.sts) ensure(live.spec.replicas === 0 && !live.status?.replicas)
    if (stopping && (obj === plan.sts || obj === plan.state)) {
      ensure(live.metadata.uid === obj.metadata.uid)
      if (obj === plan.sts) ensure(equal({ ...obj.spec, replicas: 0 }, live.spec))
      else {
        const next = json(live, 'state.json')
        lifecycle(plan.dynamic ? next.lifecycle : next, plan.server)
        if (plan.dynamic) {
          const before = json(obj, 'state.json')
          ensure(equal(next.binding, before.binding) && next.pvc_uid === before.pvc_uid)
        }
      }
      Object.assign(obj, live)
    } else sameVersion(obj, live)
  }
}

export async function noWriters(k: Kube, claim: Resource) {
  const pods = await k.list(games, 'pods')
  ensure(
    !pods.some((p) =>
      p.spec.volumes?.some((v: Resource) => v.persistentVolumeClaim?.claimName === claim.metadata.name),
    ),
  )
  if (
    (await k.list('', 'volumeattachments.storage.k8s.io')).some(
      (a) => a.spec.source.persistentVolumeName === claim.spec.volumeName,
    )
  )
    throw Error(messages.deletion.attached)
}

export async function operationsIdle(k: Kube, plan: Plan) {
  if (plan.dynamic) {
    for (const r of await k.list(games, registrations))
      ensure(['succeeded', 'failed'].includes(r.status?.state))
  }
  for (const resource of await k.list(router, 'configmaps')) {
    const name = resource.metadata.name
    if (name.startsWith('astro-router-state-'))
      lifecycle(json(resource, 'state.json'), name.slice('astro-router-state-'.length))
    if (plan.dynamic && name.startsWith('astro-router-slot-state-')) {
      const value = json(resource, 'state.json')
      if (Object.keys(value).length) lifecycle(value.lifecycle, serverId(value.lifecycle.server_id))
    }
  }
}

export async function idle(
  home: string,
  k: Kube,
  plan: Plan,
  world: ReturnType<typeof cluster>,
  ports: Ports,
  verify: () => Promise<void>,
) {
  await operationsIdle(k, plan)
  const target = await world.target(plan.server)
  const running = usable(target, plan.server)
  ensure(!target.others.length)
  if (!running) await noWriters(k, plan.claim)
  else {
    const users = (await k.list(games, 'pods')).filter((p) =>
      p.spec.volumes?.some((v: Resource) => v.persistentVolumeClaim?.claimName === plan.claim.metadata.name),
    )
    const owner = only(users).metadata
    ensure(
      !owner.deletionTimestamp &&
        owner.name === plan.server + '-0' &&
        owner.ownerReferences?.some(
          (r: Resource) => r.kind === 'StatefulSet' && r.controller && r.uid === plan.sts.metadata.uid,
        ),
    )
  }
  const all = await k.list(games, 'statefulsets.apps')
  ensure(all.some((s) => s.metadata.uid === plan.sts.metadata.uid))
  let verified = false
  for (const sts of all) {
    const id = serverId(sts.metadata.name)
    if (id !== plan.server && sts.spec.replicas === 0 && !sts.status?.replicas) continue
    const active = id === plan.server ? running : usable(await world.target(id), id)
    if (!active) continue
    if (!verified) {
      const origin = new URL(current(home).url)
      const ingress = await k.get(router, 'ingresses.networking.k8s.io', 'astro-api')
      ensure(!origin.port && ingress.spec.rules.some((r: Resource) => r.host === origin.hostname))
      await verify()
      verified = true
    }
    const { players } = await guests(ports.api, id, messages.deletion.players)
    if (players === null) throw Error(messages.deletion.unsafe)
    if (players) throw Error(id + ' ' + messages.deletion.players(String(players)))
  }
  return running
}
