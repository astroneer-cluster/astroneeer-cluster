// Fail closed unless the checked registration, inventory and immutable template agree.
import { isDeepStrictEqual as equal } from 'node:util'
import { isIPv4 } from 'node:net'
import {
  type Resource,
  identifier,
  parse,
  validate,
  owned,
  service,
  unicast,
  INVENTORY,
  requireCondition as ensure,
} from './inventory.ts'

export const API = 'system:serviceaccount:astro-router:astro-api'
export const ISSUER = 'system:serviceaccount:astro-router:astro-checker-issuer'
export const CONTROL = 'system:serviceaccount:astro-router:astro-router-control'
const registrations =
  '/apis/games.astroneer-cluster.github.io/v1alpha1/namespaces/astro-servers/astroneerservers/'
const inventoryPath = '/api/v1/namespaces/astro-servers/configmaps/' + INVENTORY
const workloads = '/apis/apps/v1/namespaces/astro-servers/statefulsets/'
type Get = (path: string) => Promise<Resource>

export function render(template: Resource, registration: Resource, slot: Resource): Resource[] {
  ensure(template.revision && registration.spec.templateRevision === template.revision)
  const values: Record<string, string> = {
    SERVER_ID: registration.metadata.name,
    UID: registration.metadata.uid,
    IPV4: slot.ipv4,
    PORT_TEXT: String(slot.port),
  }
  function expand(value: any): any {
    if (Array.isArray(value)) return value.map(expand)
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expand(item)]))
    if (value === '$' + '{GAME_SERVICE_PORT}') return slot.gameServicePort
    if (value === '$' + '{PORT}') return slot.port
    if (typeof value === 'string')
      return value.replace(/\$\{(SERVER_ID|UID|IPV4|PORT_TEXT)\}/g, (_, k) => values[k])
    return value
  }
  return expand(template.resources)
}

export function privateIp(ip: string) {
  return typeof ip === 'string' && isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip)
}
function cleanMetadata(meta: Resource) {
  for (const key of ['deletionTimestamp', 'ownerReferences', 'annotations', 'finalizers', 'generateName']) {
    const value = meta[key]
    ensure(!value || (typeof value === 'object' && Object.keys(value).length === 0))
  }
}
export function verify(obj: Resource, expected: Resource) {
  ensure(obj.kind === expected.kind && obj.apiVersion === expected.apiVersion)
  for (const [key, value] of Object.entries(expected.metadata)) ensure(equal(obj.metadata[key], value))
  cleanMetadata(obj.metadata)
  if (obj.kind === 'ConfigMap') {
    ensure(obj.immutable === true && !obj.binaryData && equal(obj.data, expected.data))
    return
  }
  const spec = structuredClone(obj.spec)
  const approved = expected.spec
  if (obj.kind === 'Service') {
    let ip = approved.clusterIP
    if (!('clusterIP' in approved) && 'clusterIP' in spec) {
      ip = spec.clusterIP
      ensure(privateIp(ip))
      delete spec.clusterIP
    }
    const defaults = {
      clusterIPs: [ip],
      ipFamilies: ['IPv4'],
      ipFamilyPolicy: 'SingleStack',
      internalTrafficPolicy: 'Cluster',
      sessionAffinity: 'None',
    }
    for (const [key, value] of Object.entries(defaults)) {
      if (key in spec) ensure(equal(spec[key], value))
      delete spec[key]
    }
  } else {
    ensure(obj.kind === 'StatefulSet')
    const pod = spec.template.spec
    ensure(!('serviceAccount' in pod) || pod.serviceAccount === 'astro-game')
    delete pod.serviceAccount
    delete spec.volumeClaimTemplates[0].status
  }
  ensure(equal(spec, approved))
}

function future(time: unknown) {
  ensure(
    typeof time === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(time) &&
      Date.parse(time) > Date.now(),
  )
}
export function active(record: Resource) {
  ensure(record.status.state === 'running')
  future(record.status.deadline)
}
export function approvedOrigin(slot: Resource, origins: Resource[]) {
  const matching = origins.filter((entry) => entry.slot_id === slot.id)
  ensure(matching.length === 1)
  const [origin] = matching
  if (!('ingress' in slot)) {
    ensure(unicast(slot.ipv4) && !slot.ipv4.startsWith('127.') && service(origin.service))
    ensure(equal(origin, { slot_id: slot.id, service: origin.service, port: 8777, direct_ipv4: slot.ipv4 }))
  } else {
    ensure(
      slot.ingress === 'playit' &&
        equal(origin, { slot_id: slot.id, service: slot.originService, port: slot.originServicePort }),
    )
  }
}

async function checkReservation(previous: Resource, obj: Resource, origins: Resource[], get: Get) {
  const key = 'reservations.json'
  const before = parse(previous.data[key]),
    after = parse(obj.data[key])
  validate(before)
  validate(after)
  ensure(before.version === after.version && before.slots.length === after.slots.length)
  const indices = before.slots
    .map((_: unknown, i: number) => i)
    .filter((i: number) => !equal(before.slots[i], after.slots[i]))
  ensure(indices.length === 1)
  const old = before.slots[indices[0]],
    slot = after.slots[indices[0]]
  ensure(!old.owner && slot.owner?.kind === 'registration' && equal(slot, { ...old, owner: slot.owner }))
  approvedOrigin(slot, origins)
  const record = await get(registrations + slot.owner.serverId)
  ensure(record.metadata.uid === slot.owner.uid && record.spec.serverId === slot.owner.serverId)
  active(record)
  ensure(record.status.stage === 'reserve_endpoint')
  for (const key of ['labels', 'annotations', 'ownerReferences', 'finalizers'])
    ensure(equal(previous.metadata[key], obj.metadata[key]))
  ensure(equal(previous.data, { ...obj.data, [key]: previous.data[key] }))
  ensure(equal(previous.binaryData, obj.binaryData) && equal(previous.immutable, obj.immutable))
}

export function checkCertificate(obj: Resource, registration: Resource) {
  active(registration)
  ensure(registration.status.stage === 'prepare_resources')
  const { name, uid } = registration.metadata
  const meta = obj.metadata
  cleanMetadata(meta)
  ensure(
    equal(meta.labels, { 'games.astroneer-cluster.github.io/registration-uid': uid }) &&
      obj.immutable === true,
  )
  const secretName = name + '-checker-health-tls'
  if (obj.kind === 'Secret') {
    ensure(meta.name === secretName && obj.type === 'Opaque' && !obj.stringData)
    ensure(equal(Object.keys(obj.data).sort(), ['client-ca.crt', 'tls.crt', 'tls.key']))
  } else {
    ensure(obj.kind === 'ConfigMap' && meta.name === name + '-checker-ready' && !obj.binaryData)
    const notAfter = obj.data.notAfter
    future(notAfter)
    ensure(
      equal(obj.data, {
        registrationUid: uid,
        secretName,
        dnsName: name + '-checker.astro-servers.svc',
        notAfter,
      }),
    )
  }
}

export async function admit(request: Resource, template: Resource, origins: Resource[], get: Get) {
  ensure(request.namespace === 'astro-servers')
  const actor = request.userInfo.username,
    obj = request.object
  if (request.operation === 'UPDATE' && obj.kind === 'ConfigMap') {
    ensure(actor === API && request.name === INVENTORY)
    await checkReservation(request.oldObject, obj, origins, get)
    return
  }
  const scale = request.subResource === 'scale'
  let server
  if (scale) {
    ensure(
      actor === CONTROL &&
        request.operation === 'UPDATE' &&
        obj.kind === 'Scale' &&
        [undefined, 0, 1].includes(obj.spec.replicas),
    )
    server = request.name
  } else if (actor === ISSUER) {
    ensure(request.operation === 'CREATE')
    const suffix = obj.kind === 'Secret' ? '-checker-health-tls' : '-checker-ready'
    ensure(obj.metadata.name.endsWith(suffix))
    server = obj.metadata.name.slice(0, -suffix.length)
  } else {
    ensure(actor === API && request.operation === 'CREATE')
    server = obj.metadata.labels['app.kubernetes.io/instance']
  }
  identifier(server)
  const record = await get(registrations + server)
  ensure(record.metadata.name === server)
  const pool = parse((await get(inventoryPath)).data['reservations.json'])
  const slot = owned(pool, record)
  approvedOrigin(slot, origins)
  if (actor === ISSUER) return checkCertificate(obj, record)
  const expected = render(template, record, slot)
  const { status } = record
  if (scale) {
    ensure(status.stage === 'start_server' && status.resourcesPrepared === true)
    if (status.state !== 'succeeded') active(record)
    const workload = expected.at(-1)!
    // Portable storage still requires a verified previous-writer fence.
    if (obj.spec.replicas === 1) {
      const claims = workload.spec.volumeClaimTemplates
      ensure(claims.length === 1 && claims[0].spec.storageClassName === 'local-path')
    }
    const parent = await get(workloads + server)
    ensure(
      parent.metadata.uid &&
        parent.metadata.uid === request.oldObject.metadata.uid &&
        [0, 1].includes(parent.spec.replicas),
    )
    workload.spec.replicas = parent.spec.replicas
    verify(parent, workload)
  } else {
    active(record)
    ensure(status.stage === 'prepare_resources' && !status.resourcesPrepared)
    const targets = expected.filter((resource) => resource.metadata.name === obj.metadata.name)
    ensure(targets.length === 1)
    verify(obj, targets[0])
  }
}
