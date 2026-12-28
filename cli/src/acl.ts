import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  active,
  overlapping,
  parsePolicy,
  plan,
  verify,
  type Change,
  type Intent,
  type Managed,
  type Policy,
} from './acl-policy.js'
import { serverId } from './contract.js'
import { messages } from './messages/index.js'
import { current, exchange } from './profile.js'

type Options = { apply?: boolean; timeout?: number }
type Send = ReturnType<typeof exchange>
const path = (server: string) => '/api/' + serverId(server) + '/ip-acl'

async function read(send: Send, server: string, timeout: number) {
  const reply = await send(path(server), { timeout })
  return parsePolicy(server, reply.data)
}

export function readPolicy(home: string, server: string) {
  return read(exchange(current(home)), server, 10000)
}

function edit(p: Managed, change: Change) {
  const base = path(p.server_id)
  const precondition = { key: randomUUID(), ifMatch: '"' + p.binding_id + ':' + p.desired_revision + '"' }
  switch (change.action) {
    case 'mode':
      return { url: base + '/mode', method: 'PUT', body: { mode: change.mode }, ...precondition } as const
    case 'add':
      return {
        url: base + '/entries',
        method: 'POST',
        body: { cidr: change.cidr, expires_at: change.expires_at },
        ...precondition,
      } as const
    case 'remove':
      return { url: base + '/entries/' + change.entry_id, method: 'DELETE', ...precondition } as const
  }
}

const transient = (e: unknown) =>
  e instanceof Error && ('transient' in e || ('status' in e && e.status === 503))
const remaining = (deadline: number) => Math.max(0, Math.min(10000, Math.ceil(deadline - performance.now())))

async function mutate(send: Send, before: Managed, change: Change, deadline: number) {
  const { url, ...request } = edit(before, change)
  for (let attempt = 0; ; attempt++) {
    const timeout = remaining(deadline)
    if (!timeout) throw Error(messages.acl.timeout)
    try {
      const { status, data } = await send(url, { ...request, timeout })
      const next = verify(before, change, parsePolicy(before.server_id, data))
      if ((next.status === 'applied') !== (status === 200)) throw Error(messages.api.mismatch)
      return next
    } catch (e) {
      if (e instanceof Error && 'status' in e && (e.status === 409 || e.status === 412))
        throw Error('HTTP ' + e.status + ' · ' + messages.acl.refresh)
      if (!transient(e) || attempt > 0) throw e
    }
  }
}

function report(policy: Policy, now: number, change?: Change, preview = false) {
  const count = active(policy.entries, now)
  const proposed = change?.action === 'mode' ? change.mode : policy.mode
  const delta = change?.action === 'add' ? 1 : change?.action === 'remove' ? -active([change], now) : 0
  return {
    ...policy,
    applied_mode: policy.status === 'applied' ? policy.mode : null,
    active_entries: count,
    preview,
    change,
    overlapping_entries: change ? overlapping(policy.entries, change, now) : undefined,
    proposed_mode: proposed,
    proposed_active_entries: count + (preview ? delta : 0),
  }
}

type Report = ReturnType<typeof report>
export function describe(r: Report, showEntries = true, hideAddress = false) {
  const t = messages.acl
  const lines = [
    r.server_id + ' · UDP ' + r.listener_port + ' · ' + r.status,
    t.desired +
      ' ' +
      (r.mode ?? '-') +
      ' @ ' +
      (r.desired_revision ?? '-') +
      ' · ' +
      t.applied +
      ' ' +
      (r.applied_mode ?? '-') +
      ' @ ' +
      (r.applied_revision ?? '-'),
  ]
  if (r.status === 'unsupported') return [...lines, t.unsupported].join('\n')
  if (showEntries)
    for (const e of r.entries) lines.push(e.entry_id + '  ' + e.cidr + '  ' + (e.expires_at ?? t.permanent))
  lines.push(t.active + ' ' + r.active_entries)
  const change = r.change
  if (change && r.preview) {
    const intent =
      change.action === 'mode'
        ? change.mode
        : (hideAddress ? '' : change.cidr + ' · ') + (change.expires_at ?? t.permanent)
    lines.push(
      change.action +
        ' ' +
        intent +
        ' · ' +
        t.active +
        ' ' +
        r.active_entries +
        ' → ' +
        r.proposed_active_entries,
    )
    if (r.overlapping_entries?.length) lines.push(t.overlap + ' ' + r.overlapping_entries.join(', '))
    if (change.action === 'add') lines.push(t.broader)
    if (change.action === 'remove') lines.push(t.revoke)
    if (change.action === 'mode' && change.mode === 'allowlist') lines.push(t.restrict)
    lines.push(t.recovery + ' astroctl acl list ' + r.server_id)
  }
  if (r.proposed_mode === 'open') lines.push(t.open)
  else if (r.proposed_active_entries === 0) lines.push(t.empty)
  if (r.status === 'failed' || r.status === 'pending') lines.push(t.unconfirmed)
  return lines.join('\n')
}

export async function acl(
  home: string,
  server: string,
  input: Intent | undefined,
  opts: Options,
  progress: (plan: Report) => void,
) {
  const send = exchange(current(home))
  const deadline = performance.now() + (opts.timeout ?? 30) * 1000
  const before = await read(send, server, remaining(deadline))
  const now = Date.now()
  if (!input || before.status === 'unsupported') return report(before, now)
  const change = plan(before, input, now)
  const preview = report(before, now, change, true)
  if (!opts.apply) return preview
  progress(preview)
  let latest = await mutate(send, before, change, deadline)
  while (latest.status === 'pending') {
    const timeout = remaining(deadline)
    if (!timeout) break
    try {
      const candidate = await read(send, server, timeout)
      latest = verify(before, change, candidate)
    } catch (e) {
      if (!transient(e)) throw e
    }
    if (latest.status === 'pending') await delay(Math.min(500, remaining(deadline)))
  }
  return report(latest, Date.now(), change)
}
