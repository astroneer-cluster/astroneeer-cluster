import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { release } from 'node:os'
import { createInterface } from 'node:readline/promises'
import { join } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { z } from 'zod'
import { network, parsePolicy } from './acl-policy.js'
import { serverId } from './contract.js'
import { messages } from './messages/index.js'
import { current, transport } from './profile.js'

const text = messages.gateway
const entry = z.strictObject({
  server: z.string(),
  lan: z.ipv4(),
  wan: z.ipv4(),
  port: z.int().min(1024).max(65535),
  protocol: z.literal('UDP'),
  workload: z.string().min(1),
  root: z.string(),
  control: z.string(),
  marker: z.string().regex(/^astro-[0-9a-f]{24}$/),
  lease: z.int().nonnegative(),
  state: z.enum(['creating', 'verified', 'removed', 'absent']),
})
type Entry = z.infer<typeof entry>
type Run = (file: string, args: string[]) => string
export type Gateway = {
  run?: Run
  confirm: (question: string) => Promise<boolean>
  check?: () => Promise<unknown>
}
type Target = { server: string; lan: string; wan: string; port: number }
type RecordView = Target & { owned: boolean; record?: Entry; manual: boolean }
const runLocal: Run = (file, args) =>
  execFileSync(file, args, {
    encoding: 'utf8',
    // Ubuntu miniupnpc may take eight seconds for discovery alone.
    timeout: file === 'upnpc' ? 16000 : 8000,
    maxBuffer: 128 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

export async function consent(question: string) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return /^y(es)?$/i.test((await rl.question(question + ' [y/N] ')).trim())
  } catch {
    return false
  } finally {
    rl.close()
  }
}

function read(path: string, privateFile = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return ''
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 65536 ||
    (privateFile && process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  )
    throw Error(text.invalid)
  return readFileSync(path, 'utf8')
}

function setting(body: string, key: string) {
  const rows = body.split('\n').filter((line) => line.startsWith(key + '='))
  if (rows.length > 1) throw Error(text.invalid)
  return rows[0]?.slice(key.length + 1) ?? ''
}

function location(home: string, server: string) {
  serverId(server)
  const dir = join(home, 'gateway')
  const info = lstatSync(dir, { throwIfNoEntry: false })
  if (
    info &&
    (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077)))
  )
    throw Error(text.invalid)
  return join(dir, server + '.json')
}
function saved(home: string, server: string) {
  const raw = read(location(home, server), true)
  if (!raw) return
  const current = entry.parse(JSON.parse(raw))
  if (current.server !== server) throw Error(text.invalid)
  return current
}
function save(home: string, record: Entry) {
  const file = location(home, record.server)
  const temp = file + '.' + randomUUID()
  writeFileSync(temp, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600, flush: true })
  renameSync(temp, file)
}

// The installer owns the active assignment. A retired port remains reserved across setup runs.
export function connection(
  home: string,
  server: string,
  endpoint: string,
  workload?: string,
): RecordView | undefined {
  serverId(server)
  const cfg = read(join(home, 'setup/network.env'))
  const mode = setting(cfg, 'CONNECTION_' + server)
  if (mode !== 'router' && (mode || setting(cfg, 'PLAYIT') !== 'no')) return
  const [wan, rawPort] = endpoint.split(':')
  const port = Number(rawPort)
  const lan = setting(cfg, 'LAN_' + server)
  const method = setting(cfg, 'FORWARD_' + server)
  const enrolled = setting(read(join(home, 'setup/acl.env'), true), 'FORWARD_' + server)
  if (![method, enrolled].every((value) => ['', 'upnp', 'manual'].includes(value))) throw Error(text.invalid)
  if (method && enrolled && method !== enrolled) throw Error(text.invalid)
  const manual = (method || enrolled) === 'manual'
  const record = manual ? undefined : saved(home, server)
  const owned =
    !!record &&
    record.state === 'verified' &&
    (!workload || record.workload === workload) &&
    record.lan === lan &&
    record.port === port &&
    record.wan === wan &&
    setting(cfg, 'ADDRESS_' + server) === wan
  return { server, lan: isIPv4(lan) ? lan : '', wan, port, owned, record, manual }
}
export function describe(target: RecordView) {
  const { server, port, lan, owned } = target
  const rule = `${server} UDP ${port} → ${lan || messages.network.unknown}:${port}`
  return { server, port, lan, owned, rule, action: owned ? text.offer : text.manualRemove }
}

function available(t: Target) {
  return (
    Number.isInteger(t.port) &&
    t.port >= 1024 &&
    t.port <= 65535 &&
    ![1234, 6443, 8080, 8443, 8444, 8445, 8446, 8472, 10250].includes(t.port) &&
    isIPv4(t.lan) &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(t.lan) &&
    isIPv4(t.wan) &&
    !/^(0\.|10\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|22[4-9]\.|2[3-5]\d\.)/.test(
      t.wan,
    )
  )
}

function active(home: string, server: string) {
  serverId(server)
  const cfg = read(join(home, 'setup/network.env'), true)
  const ids = read(join(home, 'setup/servers.env'), true)
  const port = Number(setting(ids, 'PORT_' + server))
  if (
    !ids.split('\n').some((row) => /^SERVER_\d+_ID=/.test(row) && row.endsWith('=' + server)) ||
    ids.split('\n').filter((line) => /^(PORT|RETIRED)_/.test(line) && line.endsWith('=' + port)).length !== 1
  )
    throw Error(text.invalid)
  const result = connection(home, server, setting(cfg, 'ADDRESS_' + server) + ':' + port)
  if (!result || setting(cfg, 'CONNECTION_' + server) !== 'router') throw Error(text.invalid)
  return result
}

function one(value: string, pattern: RegExp) {
  const found = [...value.matchAll(pattern)]
  if (found.length !== 1) throw Error(text.invalid)
  return found[0][1]
}

function selectedRoute(t: Target, run: Run) {
  const route = run('ip', ['-4', 'route', 'get', '192.0.2.1'])
  const via = one(route, /\bvia ([0-9.]+)\b/g)
  if (!isIPv4(via) || one(route, /\bsrc ([0-9.]+)\b/g) !== t.lan) throw Error(text.invalid)
  return { via, dev: one(route, /\bdev ([a-zA-Z0-9_.-]{1,15})(?=\s|$)/g) }
}

// Treat discovery and the mapping table as untrusted. Never pass an arbitrary gateway URL to a write.
function inspect(t: Target, run: Run) {
  const { via, dev } = selectedRoute(t, run)
  const result = run('upnpc', ['-m', t.lan, '-l'])
  const onGateway = (url: string) =>
    /^http:\/\/[0-9.]+(:\d+)?\/[A-Za-z0-9._/-]+$/.test(url) && new URL(url).hostname === via
  const roots = new Set([...result.matchAll(/^\s*desc: (\S+)$/gm)].map((match) => match[1]).filter(onGateway))
  const root = [...roots][0]
  const control = one(result, /^Found valid IGD : (\S+)$/gm)
  if (
    roots.size !== 1 ||
    !onGateway(control) ||
    one(result, /^Local LAN ip address : (\S+)$/gm) !== t.lan ||
    one(result, /^ExternalIPAddress\s*=\s*(\S+)$/gm) !== t.wan
  )
    throw Error(text.invalid)
  const table = result.split(/^ +i protocol exPort->inAddr:inPort description remoteHost leaseTime\s*$/m)
  if (table.length !== 2) throw Error(text.invalid)
  let mapping: { lan: string; port: number; marker: string; lease: number } | undefined
  const rows = table[1].trim().split('\n').filter(Boolean)
  if (rows.at(-1) === 'GetGenericPortMappingEntry() returned 713 (SpecifiedArrayIndexInvalid)') rows.pop()
  for (const [index, line] of rows.entries()) {
    const row = /^\s*(\d+)\s+(TCP|UDP)\s+(\d+)->([\d.]+):(\d+)\s+'([^']*)' '([^']*)' (\d+)$/.exec(line)
    if (!row || Number(row[1]) !== index) throw Error(text.invalid)
    if (row[2] !== 'UDP' || Number(row[3]) !== t.port) continue
    if (mapping || row[7]) throw Error(text.invalid)
    mapping = { lan: row[4], port: Number(row[5]), marker: row[6], lease: Number(row[8]) }
  }
  return { root, control, mapping, via, dev }
}

// The prefix comes from the kernel's connected route for the verified source.
// A gateway discovery alone cannot establish how the gateway translates packets.
export function gatewaySources(
  lan: string,
  wan: string,
  port: number,
  run: Run = runLocal,
  method: 'upnp' | 'manual' = 'upnp',
) {
  const target = { server: '', lan, wan, port }
  if (
    !available(target) ||
    (run === runLocal && (process.platform !== 'linux' || /microsoft/i.test(release())))
  )
    throw Error(text.invalid)
  return sourceFacts(target, run, method === 'manual' ? selectedRoute(target, run) : inspect(target, run))
}

function sourceFacts({ lan, wan }: Target, run: Run, { dev, via }: ReturnType<typeof selectedRoute>) {
  const routes = (...args: string[]) => JSON.parse(run('ip', ['-j', '-4', 'route', 'show', ...args]))
  const defaults = routes('default')
  if (
    !Array.isArray(defaults) ||
    defaults.length !== 1 ||
    defaults[0].gateway !== via ||
    defaults[0].dev !== dev ||
    defaults[0].nexthops ||
    dev === '.' ||
    dev === '..'
  )
    throw Error(text.invalid)
  const path = run('readlink', ['-e', '/sys/class/net/' + dev + '/device']).trim()
  if (!path.startsWith('/sys/devices/') || path.includes('/virtual/')) throw Error(text.invalid)
  const connected = z
    .array(
      z.object({
        dst: z.string(),
        protocol: z.string().optional(),
        prefsrc: z.string().optional(),
        gateway: z.string().optional(),
        scope: z.string().optional(),
        flags: z.array(z.string()).optional(),
      }),
    )
    .parse(routes('dev', dev, 'scope', 'link'))
    .filter((r) => r.prefsrc === lan)
    // Ubuntu can add a link-scoped DHCP host route for the gateway itself.
    .filter((r) => !(r.protocol === 'dhcp' && r.dst === via && !r.gateway && !r.flags?.includes('linkdown')))
  if (connected.length !== 1) throw Error(text.invalid)
  const r = connected[0]
  const bits = Number(r.dst.split('/')[1])
  const min = lan.startsWith('10.') ? 8 : lan.startsWith('172.') ? 12 : 16
  if (
    r.protocol !== 'kernel' ||
    r.gateway ||
    (r.scope && r.scope !== 'link') ||
    r.flags?.includes('linkdown') ||
    bits < min ||
    bits > 30 ||
    via === lan ||
    network(lan + '/' + bits) !== r.dst ||
    network(via + '/' + bits) !== r.dst
  )
    throw Error(text.invalid)
  for (const ip of [lan, via]) {
    const host = ip.split('.').reduce((n, b) => n * 256 + Number(b), 0) % 2 ** (32 - bits)
    if (host === 0 || host === 2 ** (32 - bits) - 1) throw Error(text.invalid)
  }
  return [lan, wan, r.dst, dev, via].join(' ')
}

function verifiedGateway(home: string, t: Target, run: Run, live: Awaited<ReturnType<typeof liveTarget>>) {
  const gateway = inspect(t, run)
  const saved = read(join(home, 'setup/acl.env'), true)
  const facts = setting(saved, 'SOURCES_' + t.server)
  if (facts) {
    const policy = live.policy
    if (
      !policy ||
      policy.binding_id !== setting(saved, 'BINDING_' + t.server) ||
      facts !== sourceFacts(t, run, gateway)
    )
      throw Error(text.invalid)
    if (policy.desired_revision === 1) {
      const cidrs = [t.wan + '/32', facts.split(' ')[2]]
      if (
        policy.mode !== 'allowlist' ||
        policy.entries.length !== 2 ||
        !policy.entries.every((e) => e.expires_at === null && cidrs.includes(e.cidr))
      )
        throw Error(text.invalid)
    }
  }
  return { ...gateway, facts }
}

function exact(g: ReturnType<typeof inspect>, e: Entry) {
  return (
    g.root === e.root &&
    g.control === e.control &&
    !!g.mapping &&
    g.mapping.lan === e.lan &&
    g.mapping.port === e.port &&
    g.mapping.marker === e.marker &&
    g.mapping.lease === e.lease
  )
}
async function locked<T>(home: string, task: () => Promise<T>) {
  const dir = join(home, 'gateway')
  mkdirSync(dir, { mode: 0o700, recursive: true })
  const path = join(dir, 'write.lock')
  writeFileSync(path, '', { flag: 'wx', mode: 0o600 })
  try {
    return await task()
  } finally {
    unlinkSync(path)
  }
}

type Status = 'verified' | 'manual' | 'pending' | 'removed' | 'absent' | 'retained'
function report(target: RecordView, status: Status, remove = false) {
  const { rule } = describe(target)
  const hint = ['verified', 'removed', 'absent', 'manual'].includes(status)
    ? ''
    : remove
      ? text.manualRemove
      : text.manual
  return { status, rule, message: [rule, text[status], hint].filter(Boolean).join(' ') }
}

async function liveTarget(t: Target, run: Run, context: string, check: () => Promise<unknown>) {
  if (
    context !== 'astroneer' ||
    (run === runLocal && (process.platform !== 'linux' || /microsoft/i.test(release())))
  )
    throw Error(text.invalid)
  const get = (ns: string, resource: string) =>
    JSON.parse(run('kubectl', ['--context', context, '-n', ns, 'get', resource, '-o', 'json']))
  const relay = get('astro-router', 'deployment/astro-router-relay')
  const spec = relay.spec.template.spec
  const container = spec.containers.find((c: { name: string }) => c.name === 'relay')
  if (
    relay.metadata.deletionTimestamp ||
    !Number.isSafeInteger(relay.metadata.generation) ||
    relay.status.observedGeneration !== relay.metadata.generation ||
    relay.spec.replicas !== 1 ||
    relay.status.replicas !== 1 ||
    relay.status.updatedReplicas !== 1 ||
    relay.status.readyReplicas !== 1 ||
    relay.status.availableReplicas !== 1 ||
    (relay.status.terminatingReplicas ?? 0) !== 0 ||
    !container.ports.some(
      (p: { name: string; hostPort: number; containerPort: number; protocol: string }) =>
        p.name === t.server && p.hostPort === t.port && p.containerPort === t.port && p.protocol === 'UDP',
    )
  )
    throw Error(text.invalid)
  const registry = spec.volumes.find((vol: { name: string }) => vol.name === 'registry').configMap.name
  if (!/^astro-router-registry(-[a-z0-9]+)?$/.test(registry)) throw Error(text.invalid)
  const routes = JSON.parse(get('astro-router', 'configmap/' + registry).data['registry.json'])
  const route = routes.servers.find((r: { server_id: string }) => r.server_id === t.server)
  if (
    route.listener_port !== t.port ||
    route.endpoint !== t.wan + ':' + t.port ||
    route.game_service_port !== t.port ||
    ![undefined, 'legacy', 'managed'].includes(route.ip_acl_path)
  )
    throw Error(text.invalid)
  let policy
  if (route.ip_acl_path === 'managed') {
    policy = parsePolicy(t.server, await check())
    if (
      policy.status !== 'applied' ||
      policy.binding_id !== route.ip_acl_binding_id ||
      policy.listener_port !== t.port
    )
      throw Error(text.invalid)
  }
  const workload = get('astro-servers', 'statefulset/' + t.server).metadata.uid
  if (typeof workload !== 'string' || !workload) throw Error(text.invalid)
  return { workload, policy }
}

export async function offerMapping(
  home: string,
  server: string,
  { run = runLocal, confirm, check = () => transport(current(home))('/api/' + server + '/ip-acl') }: Gateway,
  context: string,
) {
  const t = active(home, server)
  const manual = report(t, 'manual')
  if (t.manual || !available(t)) return manual
  let started = false
  try {
    return await locked(home, async () => {
      const initial = await liveTarget(t, run, context, check)
      const { workload } = initial
      const before = verifiedGateway(home, t, run, initial)
      if (t.record && t.record.workload === workload && t.owned && exact(before, t.record))
        return report(t, 'verified')
      if (before.mapping || t.record || !(await confirm(text.add(describe(t).rule)))) return manual
      if (
        !equal(active(home, server), t) ||
        !equal(verifiedGateway(home, t, run, initial), before) ||
        !equal(await liveTarget(t, run, context, check), initial)
      )
        return manual
      const { lan, wan, port } = t
      const record: Entry = {
        server,
        lan,
        wan,
        port,
        protocol: 'UDP',
        workload,
        root: before.root,
        control: before.control,
        marker: 'astro-' + randomUUID().replaceAll('-', '').slice(0, 24),
        lease: 0,
        state: 'creating',
      }
      save(home, record)
      started = true
      run('upnpc', [
        '-u',
        record.root,
        '-e',
        record.marker,
        '-a',
        lan,
        String(port),
        String(port),
        'UDP',
        '0',
      ])
      if (!exact(inspect(t, run), record)) return report(t, 'pending')
      save(home, { ...record, state: 'verified' })
      return report(t, 'verified')
    })
  } catch {
    return started ? report(t, 'pending') : manual
  }
}

export async function cleanupMapping(home: string, t: RecordView, { run = runLocal, confirm }: Gateway) {
  const result = (status: Status) => report(t, status, true)
  const e = t.record
  if (
    !t.owned ||
    !e ||
    !available(t) ||
    (run === runLocal && (process.platform !== 'linux' || /microsoft/i.test(release())))
  )
    return result('retained')
  function retired() {
    const ids = read(join(home, 'setup/servers.env'), true)
    return (
      setting(ids, 'RETIRED_' + t.server) === String(t.port) &&
      !setting(ids, 'PORT_' + t.server) &&
      !ids.split('\n').some((row) => row.startsWith('PORT_') && row.endsWith('=' + t.port)) &&
      equal(connection(home, t.server, t.wan + ':' + t.port), t)
    )
  }
  try {
    return await locked(home, async () => {
      if (!retired()) return result('pending')
      if (!(await confirm(text.remove(describe(t).rule)))) return result('retained')
      const before = inspect(t, run)
      if (before.root !== e.root || before.control !== e.control) return result('pending')
      if (!before.mapping) {
        save(home, { ...e, state: 'absent' })
        return result('absent')
      }
      if (!exact(before, e) || !retired() || !equal(inspect(t, run), before)) return result('pending')
      run('upnpc', ['-u', e.root, '-d', String(t.port), 'UDP'])
      const after = inspect(t, run)
      if (after.root !== e.root || after.control !== e.control || after.mapping) return result('pending')
      save(home, { ...e, state: 'removed' })
      return result('removed')
    })
  } catch {
    return result('pending')
  }
}

export async function retryCleanup(home: string, server: string, auth: Gateway, context: string) {
  const e = saved(home, server)
  if (!e || context !== 'astroneer') throw Error(text.invalid)
  const get = ['--context', context, '-n', 'astro-router', 'get']
  const run = auth.run ?? runLocal
  const record = JSON.parse(run('kubectl', [...get, 'configmap/astroctl-retired-' + server, '-o', 'json']))
  const journal = JSON.parse(record.data['deletion.json'])
  if (
    !record.immutable ||
    journal.server !== server ||
    journal.endpoint !== e.wan + ':' + e.port ||
    !journal.resources.some(
      (r: { name: string; namespace: string; type: string; uid: string }) =>
        r.name === server &&
        r.namespace === 'astro-servers' &&
        r.type === 'statefulsets.apps' &&
        r.uid === e.workload,
    ) ||
    run('kubectl', [...get, 'configmap/astroctl-deletion', '--ignore-not-found', '-o', 'name']).trim()
  )
    throw Error(text.invalid)
  const t = connection(home, server, e.wan + ':' + e.port, e.workload)
  if (!t) throw Error(text.invalid)
  return cleanupMapping(home, t, auth)
}
