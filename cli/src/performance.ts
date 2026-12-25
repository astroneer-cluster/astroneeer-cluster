import { execFile } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { connect } from './api.js'
import { context } from './deploy.js'
import { serverId } from './contract.js'
import { messages } from './messages/index.js'

const command = promisify(execFile)
const labels = messages.performance
type Counters = Record<string, number>
type Sample = {
  localGame?: boolean
  udp: Record<string, number[] | undefined>
  throttled?: number
  oom?: number
  thermal?: Counters
  temperature?: number
  critical?: number
  memory_psi?: number
  hz?: number
  threads?: Counters
}
type Tick = { fps?: number; players?: number; qos?: string }
type Latency = {
  gateway?: number
  dns?: number
  tunnel?: number
  loss?: Record<string, number | undefined>
  hops?: { gateway?: string; dns?: string; tunnel?: string }
}
function read(path: string) {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return ''
  }
}
function names(path: string, match: RegExp) {
  try {
    return readdirSync(path).filter((name) => match.test(name))
  } catch {
    return []
  }
}
async function output(file: string, args: string[]) {
  try {
    return (
      await command(file, args, {
        timeout: 13000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, LC_ALL: 'C' },
      })
    ).stdout
  } catch (error) {
    const failed = error as { code?: number; stdout?: string }
    if (file === 'ping' && failed.code === 1) return failed.stdout
    return undefined
  }
}
export function udpErrors(raw: string) {
  const lines = raw.split('\n').filter((line) => line.startsWith('Udp:'))
  if (lines.length !== 2) return
  const [keys, values] = lines.map((line) => line.split(/\s+/))
  const counters = ['InErrors', 'RcvbufErrors', 'SndbufErrors'].map((key) =>
    Number(values[keys.indexOf(key)]),
  )
  if (counters.every(Number.isSafeInteger)) return counters
}
export function thread(raw: string) {
  const values = raw.slice(raw.lastIndexOf(')') + 2).split(' ')
  const ticks = Number(values[11]) + Number(values[12])
  const start = Number(values[19])
  if (Number.isSafeInteger(ticks) && Number.isSafeInteger(start)) return { ticks, start }
}
export function nextHop(raw: string | undefined) {
  return raw?.match(/ via ([0-9.]+ dev \S+)/)?.[1]
}
export function pingMax(raw: string) {
  const value = raw.match(/min\/avg\/max\/[a-z]+ = [\d.]+\/[\d.]+\/([\d.]+)\//)
  if (value && Number.isFinite(Number(value[1]))) return Number(value[1])
}
export function pingStats(raw: string) {
  return { max: pingMax(raw), loss: number(raw.match(/([\d.]+)% packet loss/)?.[1]) }
}
function number(value: string | undefined) {
  if (value && Number.isFinite(Number(value))) return Number(value)
}
function sampleHost(sample: Sample) {
  sample.thermal = {}
  for (const cpu of names('/sys/devices/system/cpu', /^cpu\d+$/)) {
    const dir = '/sys/devices/system/cpu/' + cpu + '/thermal_throttle/'
    for (const file of names(dir, /_total_time_ms$/)) {
      const value = number(read(dir + file))
      if (value !== undefined) sample.thermal[cpu + file] = value
    }
  }
  for (const zone of names('/sys/class/thermal', /^thermal_zone\d+$/)) {
    const dir = '/sys/class/thermal/' + zone + '/'
    if (read(dir + 'type') !== 'x86_pkg_temp') continue
    const temp = number(read(dir + 'temp'))
    const point = names(dir, /^trip_point_\d+_type$/).find((file) => read(dir + file) === 'critical')
    const limit = point && number(read(dir + point.replace('type', 'temp')))
    if (
      temp !== undefined &&
      limit &&
      limit > 0 &&
      temp / limit > (sample.temperature ?? 0) / (sample.critical ?? 1)
    ) {
      sample.temperature = temp / 1000
      sample.critical = limit / 1000
    }
  }
  sample.memory_psi = number(read('/proc/pressure/memory').match(/^some avg10=([\d.]+)/)?.[1])
}
function collect({ ids, slots }: ReturnType<typeof discover>, hz?: number) {
  const sample: Sample = { udp: {}, hz, threads: {} }
  for (const role of slots) sample.udp[role] = undefined
  for (const pid of names('/proc', /^\d+$/)) {
    const root = '/proc/' + pid
    const group = read(root + '/cgroup').match(/^0::(\/[^\n]*)$/m)?.[1]
    const id = group?.match(/(?:\/|-)([a-f0-9]{64})(?:\.scope)?$/)?.[1]
    const role = id && ids.get(id)
    if (!role || !group || group.includes('..')) continue
    sample.udp[role] ??= udpErrors(read(root + '/net/snmp'))
    if (role !== 'game') continue
    sample.localGame = true
    const path = '/sys/fs/cgroup' + group
    sample.throttled ??= number(read(path + '/cpu.stat').match(/^nr_throttled (\d+)$/m)?.[1])
    sample.oom ??= number(read(path + '/memory.events').match(/^oom_kill (\d+)$/m)?.[1])
    if (!/^AstroServer-Win/i.test(read(root + '/comm'))) continue
    for (const tid of names(root + '/task', /^\d+$/)) {
      const info = thread(read(root + '/task/' + tid + '/stat'))
      if (info) sample.threads![tid + '-' + info.start] = info.ticks
    }
  }
  if (sample.localGame) sampleHost(sample)
  return sample
}
function delta(a?: number, b?: number) {
  if (a !== undefined && b !== undefined && b >= a) return b - a
}
function maximum(a?: Counters, b?: Counters) {
  const values = Object.entries(b ?? {})
    .map(([key, value]) => delta(a?.[key], value))
    .filter((x) => x !== undefined)
  if (values.length) return Math.max(...values)
}
function state(warning: boolean, checks: (number | undefined)[]): 'ok' | 'warning' | 'partial' | 'unknown' {
  if (warning) return 'warning'
  if (checks.every((x) => x === undefined)) return 'unknown'
  return checks.every((x) => x !== undefined) ? 'ok' : 'partial'
}
export function summarize(a: Sample, b: Sample, seconds: number, tick: Tick, latency: Latency) {
  const fps = tick.players && tick.players > 0 ? tick.fps : undefined
  const throttled = delta(a.throttled, b.throttled)
  const oom = delta(a.oom, b.oom)
  const busy = maximum(a.threads, b.threads)
  const percent = busy !== undefined && b.hz ? Math.round((busy * 100) / (b.hz * seconds)) : undefined
  const heat = maximum(a.thermal, b.thermal)
  const udp = Object.fromEntries(
    Object.keys(b.udp).map((role) => {
      const changes = b.udp[role]?.map((v, i) => delta(a.udp[role]?.[i], v))
      return [role, changes?.every((x) => x !== undefined) ? changes : null]
    }),
  )
  const counts = Object.values(udp).map((values) => (values ? Math.max(...values) : undefined))
  const pings = [latency.gateway, latency.dns]
  if ('tunnel' in latency) pings.push(latency.tunnel)
  const loss = latency.loss && { ...latency.loss }
  // The Windows host of WSL 2 and some routers ignore ICMP. A reply that was routed through the gateway shows that it
  // forwards. A reply over another route, such as a VPN or the local network, does not.
  const { gateway, ...others } = latency.hops ?? {}
  const forwards = (['dns', 'tunnel'] as const).some(
    (key) => gateway !== undefined && others[key] === gateway && latency[key] !== undefined,
  )
  if (loss?.gateway === 100 && forwards) loss.gateway = undefined
  return {
    tick: {
      state: state(
        (fps ?? 30) < 25 || (percent ?? 0) >= 80 || !!throttled || !!oom || tick.qos === 'BestEffort',
        [percent, throttled, oom],
      ),
      profile_fps: fps,
      profile_players: tick.players,
      qos: tick.qos,
      thread_percent: percent,
      throttled,
      oom_kill: oom,
      memory_psi_avg10: b.memory_psi,
    },
    path: {
      state: state(
        counts.some((v) => (v ?? 0) > 0),
        counts,
      ),
      udp_errors: udp,
    },
    external: {
      state: state(
        pings.some((v) => (v ?? 0) > 100) ||
          (latency.gateway ?? 0) > 20 ||
          Object.values(loss ?? {}).some((v) => (v ?? 0) > 0),
        pings,
      ),
      max_ms: { gateway: latency.gateway, dns: latency.dns, tunnel: latency.tunnel },
      loss_percent: loss,
    },
    thermal: {
      state: state(!!heat || (b.temperature ?? 0) >= (b.critical ?? Infinity) * 0.9, [heat, b.temperature]),
      throttle_ms: heat,
      temperature_c: b.temperature,
      critical_c: b.critical,
    },
  }
}

const projection = String.raw`jsonpath={range .items[*]}{.metadata.name}{"\t"}{.metadata.labels.app\.kubernetes\.io/name}{"\t"}{.status.qosClass}{"\t"}{range .status.containerStatuses[*]}{.name}{"="}{.containerID}{"="}{.state.running.startedAt}{" "}{end}{"\n"}{end}`

export function discover(game: string | undefined, router: string | undefined) {
  const ids = new Map<string, string>()
  const slots = ['game']
  let qos: string | undefined
  function record(role: string, slot: string, containers: string) {
    const item = containers.split(' ').find((entry) => entry.startsWith(role + '='))
    const id = item?.match(/=containerd:\/\/([a-f0-9]{64})=.+$/)?.[1]
    if (id) ids.set(id, slot)
  }
  if (game) {
    const [, app, quality, containers = ''] = game.split('\t')
    if (app === 'astroneer-game') {
      record('game', 'game', containers)
      if (['BestEffort', 'Burstable', 'Guaranteed'].includes(quality)) qos = quality
    }
  }
  if (router === undefined) slots.push('agent')
  const next = { relay: 0, agent: 0 }
  for (const line of router?.split('\n') ?? []) {
    const [, app, , containers = ''] = line.split('\t')
    const role =
      app === 'astro-router-relay' ? 'relay' : /^playit-agent(?:-\d+)?$/.test(app) ? 'agent' : undefined
    if (!role) continue
    const slot = role + '-' + next[role]++
    slots.push(slot)
    record(role, slot, containers)
  }
  if (!next.relay) slots.push('relay')
  return { ids, slots, qos }
}

export async function probe(run: typeof output, tunnel?: string): Promise<Latency> {
  const hop = async (host?: string) => host && nextHop(await run('ip', ['-4', 'route', 'get', host]))
  const [gateway, dnsHop, tunnelHop] = await Promise.all([
    run('ip', ['-4', 'route', 'show', 'default']).then(nextHop),
    hop('1.1.1.1'),
    hop(tunnel),
  ])
  const ping = async (host?: string, device?: string) => {
    if (!host || !isIPv4(host)) return pingStats('')
    const from = device ? ['-I', device] : []
    return pingStats((await run('ping', ['-n', '-c', '10', '-w', '11', ...from, host])) ?? '')
  }
  // A VPN can route the address of the gateway to itself, so its ping has to leave through the default interface.
  const [address, , device] = gateway?.split(' ') ?? []
  const [local, dns, remote] = await Promise.all([ping(address, device), ping('1.1.1.1'), ping(tunnel)])
  return {
    gateway: local.max,
    dns: dns.max,
    ...(tunnel && { tunnel: remote.max }),
    loss: { gateway: local.loss, dns: dns.loss, ...(tunnel && { tunnel: remote.loss }) },
    hops: { gateway, dns: dnsHop, tunnel: tunnelHop },
  }
}

export async function diagnose(
  home: string,
  opts: { context: string; performance: string; tunnel?: string; profileFps?: boolean },
  run: typeof output = output,
) {
  const server = serverId(opts.performance)
  const tunnel = opts.tunnel
  if (
    tunnel !== undefined &&
    (!isIPv4(tunnel) || Number(tunnel.split('.')[0]) >= 224 || tunnel.startsWith('0.'))
  )
    throw Error(labels.target)
  const base = ['--context', context(opts.context), '--request-timeout=10s']
  const pods = (ns: string, filter: string[] = []) =>
    run('kubectl', [...base, '-n', ns, 'get', 'pods', ...filter, '-o', projection])
  const [game, router] = await Promise.all([
    pods('astro-servers', ['--field-selector', 'metadata.name=' + server + '-0']),
    pods('astro-router'),
  ])
  const target = discover(game, router)
  function report(
    discovery: 'unavailable' | 'not_local' | 'verified',
    seconds = 0,
    groups = summarize({ udp: {} }, { udp: {} }, 0, {}, {}),
  ) {
    const text = Object.entries(groups)
      .map(([key, group]) => {
        const { state, ...values } = group
        const detail = discovery === 'verified' ? JSON.stringify(values) : labels[discovery]
        return [labels[key as keyof typeof groups], labels[state], detail].join('  ')
      })
      .join('\n')
    return { data: { server, context: opts.context, discovery, seconds, ...groups }, text }
  }
  if (!Array.from(target.ids.values()).includes('game')) return report('unavailable')
  const hz = number((await run('getconf', ['CLK_TCK']))?.trim())
  const before = collect(target, hz)
  if (!before.localGame) return report('not_local')
  const start = performance.now()
  const [latency] = await Promise.all([probe(run, tunnel), delay(10000)])
  const after = collect(target, hz)
  if (!after.localGame) return report('not_local')
  const elapsed = (performance.now() - start) / 1000
  const tick: Tick = { qos: target.qos }
  if (opts.profileFps) {
    try {
      const status = await connect(home).read(server, 'status')
      tick.fps = status.average_fps ?? undefined
      tick.players = status.world?.online_players ?? undefined
    } catch {
      /* The API profile is independent of the Kubernetes context. */
    }
  }
  const groups = summarize(before, after, elapsed, tick, latency)
  if (opts.profileFps && groups.tick.profile_fps === undefined && groups.tick.state === 'ok')
    groups.tick.state = 'partial'
  return report('verified', elapsed, groups)
}
