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
type Latency = { gateway?: number; dns?: number; tunnel?: number }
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
  } catch {
    return ''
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
export function pingMax(raw: string) {
  const value = raw.match(/min\/avg\/max\/[a-z]+ = [\d.]+\/[\d.]+\/([\d.]+)\//)
  if (value && Number.isFinite(Number(value[1]))) return Number(value[1])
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
function collect(ids: Map<string, string>, hz?: number) {
  const sample: Sample = { udp: { game: undefined, relay: undefined }, hz, threads: {} }
  for (const role of ids.values()) sample.udp[role] = undefined
  for (const pid of names('/proc', /^\d+$/)) {
    const root = '/proc/' + pid
    const group = read(root + '/cgroup').match(/^0::(\/[^\n]*)$/m)?.[1]
    const id = group?.match(/(?:\/|-)([a-f0-9]{64})(?:\.scope)?$/)?.[1]
    const role = id && ids.get(id)
    if (!role || !group || group.includes('..')) continue
    sample.udp[role] ??= udpErrors(read(root + '/net/snmp'))
    if (role !== 'game') continue
    const path = '/sys/fs/cgroup' + group
    sample.throttled ??= number(read(path + '/cpu.stat').match(/^nr_throttled (\d+)$/m)?.[1])
    sample.oom ??= number(read(path + '/memory.events').match(/^oom_kill (\d+)$/m)?.[1])
    if (!/^AstroServer-Win/i.test(read(root + '/comm'))) continue
    for (const tid of names(root + '/task', /^\d+$/)) {
      const info = thread(read(root + '/task/' + tid + '/stat'))
      if (info) sample.threads![tid + '-' + info.start] = info.ticks
    }
  }
  if (Object.keys(sample.udp).some((role) => role.startsWith('relay-'))) delete sample.udp.relay
  if (sample.throttled !== undefined || sample.udp.game || Object.keys(sample.threads!).length)
    sampleHost(sample)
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
  return {
    tick: {
      state: state(
        (fps ?? 30) < 25 || (percent ?? 0) >= 80 || !!throttled || !!oom || tick.qos === 'BestEffort',
        [fps, percent, throttled, oom],
      ),
      fps,
      players: tick.players,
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
      state: state(pings.some((v) => (v ?? 0) > 100) || (latency.gateway ?? 0) > 20, pings),
      max_ms: latency,
    },
    thermal: {
      state: state(!!heat || (b.temperature ?? 0) >= (b.critical ?? Infinity) * 0.9, [heat, b.temperature]),
      throttle_ms: heat,
      temperature_c: b.temperature,
      critical_c: b.critical,
    },
  }
}

export async function diagnose(
  home: string,
  opts: { context: string; performance: string; tunnel?: string },
) {
  const server = serverId(opts.performance)
  const tunnel = opts.tunnel
  if (
    tunnel !== undefined &&
    (!isIPv4(tunnel) || Number(tunnel.split('.')[0]) >= 224 || tunnel.startsWith('0.'))
  )
    throw Error(labels.target)
  const base = ['--context', context(opts.context), '--request-timeout=10s']
  const ids = new Map<string, string>()
  const tick: Tick = {}
  const pods = async (ns: string) => {
    const raw = await output('kubectl', [...base, '-n', ns, 'get', 'pods', '-o', 'json'])
    if (!raw) return
    for (const pod of JSON.parse(raw).items) {
      const game = ns === 'astro-servers'
      if (game && pod.metadata.name !== server + '-0') continue
      const app = pod.metadata.labels?.['app.kubernetes.io/name']
      const role = game
        ? 'game'
        : app === 'astro-router-relay'
          ? 'relay'
          : /^playit-agent(?:-\d+)?$/.test(app)
            ? 'agent'
            : undefined
      if (!role) continue
      if (game) tick.qos = pod.status?.qosClass
      const container = pod.status?.containerStatuses?.find((item: { name: string }) => item.name === role)
      const id = container?.containerID?.match(/^containerd:\/\/([a-f0-9]{64})$/)?.[1]
      if (id && container.state?.running) ids.set(id, game ? role : role + '-' + ids.size)
    }
  }
  await Promise.all([pods('astro-servers'), pods('astro-router')])
  const hz = number((await output('getconf', ['CLK_TCK'])).trim())
  const before = collect(ids, hz)
  const start = performance.now()
  const gateway = (await output('ip', ['-4', 'route', 'show', 'default'])).match(/via ([0-9.]+)/)?.[1]
  const ping = async (host?: string) =>
    host && isIPv4(host) ? pingMax(await output('ping', ['-n', '-c', '10', '-w', '11', host])) : undefined
  const [local, dns, remote] = await Promise.all([ping(gateway), ping('1.1.1.1'), ping(tunnel), delay(10000)])
  const after = collect(ids, hz)
  const elapsed = (performance.now() - start) / 1000
  try {
    const status = await connect(home).read(server, 'status')
    tick.fps = status.average_fps ?? undefined
    tick.players = status.world?.online_players ?? undefined
  } catch {
    /* A missing API profile still allows host diagnostics. */
  }
  const groups = summarize(before, after, elapsed, tick, {
    gateway: local,
    dns,
    ...(tunnel && { tunnel: remote }),
  })
  const text = Object.entries(groups)
    .map(([key, group]) => {
      const { state, ...values } = group
      return [labels[key as keyof typeof groups], labels[state], JSON.stringify(values)].join('  ')
    })
    .join('\n')
  return { data: { server, context: opts.context, seconds: elapsed, ...groups }, text }
}
