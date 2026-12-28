import { z } from 'zod'
import { checked } from './contract.js'
import { messages } from './messages/index.js'

const id = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/)
const utc = z.iso.datetime().refine((s) => s.length === 20 && s.endsWith('Z'))
const mode = z.enum(['allowlist', 'open'])

export function network(raw: string) {
  const [address, prefix = '32', extra] = raw.split('/')
  if (
    extra !== undefined ||
    !z.ipv4().safeParse(address).success ||
    !/^(?:[1-9]|[12][0-9]|3[0-2])$/.test(prefix)
  )
    return
  const octets = address.split('.').map((part, i) => {
    const bits = Math.max(0, Math.min(8, Number(prefix) - 8 * i))
    return Number(part) & (255 << (8 - bits))
  })
  return octets.join('.') + '/' + prefix
}

const entry = z.strictObject({
  entry_id: id,
  cidr: z.string().refine((s) => network(s) === s),
  expires_at: utc.nullable(),
})
type Entry = z.infer<typeof entry>
const listener = { server_id: z.string(), listener_port: z.int().min(1).max(65535) }
const revision = z.int().positive()
const managed = z
  .strictObject({
    ...listener,
    binding_id: id,
    mode,
    entries: z.array(entry).max(256),
    desired_revision: revision,
    applied_revision: revision.nullable(),
    status: z.enum(['pending', 'applied', 'failed']),
  })
  .refine(
    (p) =>
      p.applied_revision === (p.status === 'applied' ? p.desired_revision : null) &&
      new Set(p.entries.map((e) => e.entry_id)).size === p.entries.length &&
      new Set(p.entries.map((e) => e.cidr)).size === p.entries.length,
  )
const policy = z.union([
  managed,
  z.strictObject({
    ...listener,
    binding_id: z.null(),
    mode: z.null(),
    entries: z.array(entry).length(0),
    desired_revision: z.null(),
    applied_revision: z.null(),
    status: z.literal('unsupported'),
  }),
])
export type Managed = z.infer<typeof managed>
export type Policy = z.infer<typeof policy>

export function parsePolicy(server: string, raw: unknown) {
  const result = checked(policy, raw)
  if (result.server_id !== server) throw Error(messages.api.otherServer)
  return result
}

export type Change =
  | { action: 'add'; cidr: string; expires_at: string | null }
  | { action: 'mode'; mode: Managed['mode'] }
  | ({ action: 'remove' } & Entry)

export type Intent =
  | { action: 'add'; value: string; expiresAt?: string }
  | { action: 'remove'; value: string }
  | { action: 'mode'; value: string }

export function plan(p: Managed, input: Intent, now: number): Change {
  const { action, value } = input
  if (action === 'mode') {
    const checked = mode.safeParse(value)
    if (!checked.success) throw Error(messages.acl.modeError)
    return { action, mode: checked.data }
  }
  if (action === 'remove') {
    const entry = p.entries.find((e) => e.entry_id === value)
    if (!entry) throw Error(messages.acl.missing)
    return { action, ...entry }
  }
  const cidr = network(value)
  const expires_at = input.expiresAt ?? null
  if (!cidr) throw Error(messages.acl.address)
  if (expires_at !== null && (!utc.safeParse(expires_at).success || Date.parse(expires_at) <= now))
    throw Error(messages.acl.date)
  if (p.entries.some((e) => e.cidr === cidr) || p.entries.length >= 256) throw Error(messages.acl.duplicate)
  return { action, cidr, expires_at }
}

export function active(entries: Entry[], now: number) {
  return entries.filter((e) => e.expires_at === null || Date.parse(e.expires_at) > now).length
}

export function overlapping(entries: Entry[], change: Change, now: number) {
  if (change.action === 'mode') return []
  const [address, prefix] = change.cidr.split('/')
  return entries
    .filter((e) => {
      if (e.cidr === change.cidr || (e.expires_at !== null && Date.parse(e.expires_at) <= now)) return false
      const [other, bits] = e.cidr.split('/')
      const common = '/' + Math.min(Number(prefix), Number(bits))
      return network(address + common) === network(other + common)
    })
    .map((e) => e.entry_id)
}

// Compare the entire proposed change, even if the acknowledgement was returned by a later GET.
export function verify(before: Managed, change: Change, after: Policy) {
  const target = change.action === 'mode' ? change.mode : before.mode
  const advance = change.action === 'mode' && before.mode === target ? 0 : 1
  if (
    after.status === 'unsupported' ||
    before.binding_id !== after.binding_id ||
    before.listener_port !== after.listener_port ||
    before.desired_revision + advance !== after.desired_revision ||
    after.mode !== target
  )
    throw Error(messages.acl.refresh)
  const keep = before.entries.filter((e) => change.action !== 'remove' || change.entry_id !== e.entry_id)
  if (
    after.entries.length !== keep.length + (change.action === 'add' ? 1 : 0) ||
    !keep.every((e) =>
      after.entries.some(
        (a) => a.entry_id === e.entry_id && a.cidr === e.cidr && a.expires_at === e.expires_at,
      ),
    ) ||
    (change.action === 'add' &&
      !after.entries.some((a) => a.cidr === change.cidr && a.expires_at === change.expires_at))
  )
    throw Error(messages.api.mismatch)
  return after
}
