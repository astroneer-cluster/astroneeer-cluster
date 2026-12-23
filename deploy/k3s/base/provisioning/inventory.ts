// Shared by the in-cluster admission guard and the operator CLI. Use only Node built-ins.
import { createHash } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { isDeepStrictEqual as equal } from 'node:util'

export const INVENTORY = 'astro-route-reservations'
const direct = ['id', 'ipv4', 'port', 'listenerPort', 'gameServicePort', 'advertisedIpv4']
const extended = [
  'id',
  'ingress',
  'tunnelId',
  'originService',
  'originServicePort',
  'ipv4',
  'port',
  'listenerPort',
  'gameServicePort',
  'gamePodPort',
  'advertisedIpv4',
  'advertisedPort',
]
export type Resource = Record<string, any>
export function requireCondition(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid or conflicting resource binding')
}
export function parse(text: string) {
  // JSON.parse validates syntax but discards duplicate keys and the spelling of integers.
  requireCondition(typeof text === 'string')
  const value = JSON.parse(text)
  const stack: Set<string>[] = []
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    if (token === '{') stack.push(new Set())
    else if (token === '}') stack.pop()
    else if (token.endsWith(':')) {
      const name = JSON.parse(token.slice(0, -1))
      const keys = stack.at(-1)!
      requireCondition(!keys.has(name))
      keys.add(name)
    } else if (!token.startsWith('"')) {
      requireCondition(/^-?\d+$/.test(token) && Number.isSafeInteger(Number(token)))
    }
  }
  return value
}

export function identifier(value: unknown): asserts value is string {
  requireCondition(
    typeof value === 'string' && value !== 'servers' && /^[a-z](?:[-a-z0-9]{0,38}[a-z0-9])?$/.test(value),
  )
}
export function service(value: unknown) {
  return typeof value === 'string' && /^[a-z](?:[-a-z0-9]{0,61}[a-z0-9])?$/.test(value)
}
export function unicast(ip: string) {
  return (
    isIPv4(ip) && ip !== '0.0.0.0' && ip !== '255.255.255.255' && (parseInt(ip) < 224 || parseInt(ip) > 239)
  )
}
function exact(value: Resource, fields: string[]) {
  requireCondition(
    Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key)),
  )
}
export function validate(pool: Resource) {
  exact(pool, ['version', 'slots'])
  const { version, slots } = pool
  requireCondition((version === 1 || version === 2) && Array.isArray(slots))
  const seen = new Set<string>()
  function record(...parts: (string | number)[]) {
    const key = JSON.stringify(parts)
    requireCondition(!seen.has(key))
    seen.add(key)
  }
  for (const s of slots) {
    const fields = version === 1 ? direct : extended.filter((k) => s.ingress !== 'direct' || k !== 'tunnelId')
    exact(s, 'owner' in s ? [...fields, 'owner'] : fields)
    identifier(s.id)
    record('id', s.id)
    requireCondition(typeof s.ipv4 === 'string' && isIPv4(s.ipv4) && s.ipv4 === s.advertisedIpv4)
    for (const k of fields) {
      if (k === 'port' || k.endsWith('Port'))
        requireCondition(Number.isInteger(s[k]) && s[k] >= 1 && s[k] <= 65535)
    }
    record('public', s.ipv4, s.port)
    record('listener', s.listenerPort)
    if (version === 1) requireCondition(s.port === 8777)
    else {
      requireCondition(unicast(s.ipv4) && s.port === s.advertisedPort && s.port === s.gamePodPort)
      requireCondition(service(s.originService))
      record('origin', s.originService, s.originServicePort)
      if (s.ingress === 'playit') {
        requireCondition(
          typeof s.tunnelId === 'string' &&
            /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s.tunnelId) &&
            !/^[0-]+$/.test(s.tunnelId),
        )
        record('tunnel', s.tunnelId)
        requireCondition(
          s.port === s.gameServicePort && s.port === s.listenerPort && s.port === s.originServicePort,
        )
      } else requireCondition(s.ingress === 'direct' && s.port === 8777)
    }
    if ('owner' in s) {
      const o = s.owner
      identifier(o.serverId)
      record('server', o.serverId)
      if (o.kind === 'registration') {
        exact(o, ['kind', 'serverId', 'uid'])
        requireCondition(typeof o.uid === 'string' && /^[^\r\n]+$/.test(o.uid))
        record('uid', o.uid)
      } else {
        exact(o, ['kind', 'serverId'])
        requireCondition(o.kind === 'legacy' && (s.ingress === 'playit' || s.gameServicePort === 8777))
      }
    }
  }
}

export function revision(slot: Resource) {
  const v2 = 'ingress' in slot
  const fields = [
    v2 ? 'v2' : 'v1',
    slot.owner.uid,
    slot.owner.serverId,
    ...(v2 ? extended : direct).map((k) => slot[k] ?? ''),
  ]
  return 'sha256:' + createHash('sha256').update(fields.join('\n')).digest('hex')
}

export function owned(pool: Resource, registration: Resource) {
  validate(pool)
  const { metadata: meta, spec, status } = registration
  requireCondition(
    meta.namespace === 'astro-servers' && !meta.deletionTimestamp && meta.name === spec.serverId,
  )
  const owner = { kind: 'registration', serverId: meta.name, uid: meta.uid }
  const slot = pool.slots.find((s: Resource) => equal(s.owner, owner))
  requireCondition(slot && (pool.version === 1 || slot.ingress === 'playit'))
  requireCondition(
    revision(slot) === status.routeRevision && equal(status.endpoint, { ipv4: slot.ipv4, port: slot.port }),
  )
  return slot
}

export function merge(current: Resource | null, desired: Resource, registry: Resource) {
  validate(desired)
  const result = structuredClone(desired)
  const target = new Map<string, Resource>()
  for (const slot of result.slots) {
    requireCondition(slot.owner?.kind !== 'registration')
    target.set(slot.id, slot)
  }
  if (current !== null) {
    validate(current)
    requireCondition(current.version <= desired.version)
    for (const slot of current.slots) {
      const next = target.get(slot.id)
      requireCondition(next)
      if (current.version < desired.version)
        requireCondition(next.ingress === 'direct' && slot.owner?.kind !== 'registration')
      if (slot.owner?.kind === 'registration') {
        requireCondition(!next.owner)
        next.owner = structuredClone(slot.owner)
      }
      for (const key of Object.keys(slot)) requireCondition(equal(next[key], slot[key]))
      requireCondition(equal(next.owner, slot.owner))
    }
  }
  validate(result)
  const legacy = new Map<string, Resource>()
  for (const slot of target.values()) if (slot.owner?.kind === 'legacy') legacy.set(slot.owner.serverId, slot)
  requireCondition(Array.isArray(registry.servers) && legacy.size === registry.servers.length)
  for (const entry of registry.servers) {
    const s = legacy.get(entry.server_id)
    requireCondition(
      s &&
        entry.endpoint === s.ipv4 + ':' + s.port &&
        entry.listener_port === s.listenerPort &&
        (Object.hasOwn(entry, 'game_service_port') ? entry.game_service_port : 8777) === s.gameServicePort,
    )
    legacy.delete(entry.server_id)
  }
  return result
}
