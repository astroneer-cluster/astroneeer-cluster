import { it, expect } from 'vitest'
import {
  udpErrors,
  thread,
  summarize,
  pingMax,
  diagnose,
  discover,
  pingStats,
  nextHop,
  probe,
} from '../src/performance.js'

it('keeps a slot for pending agents and a missing relay, with no agent slot on Direct', () => {
  const game =
    'factory-0\tastroneer-game\tBurstable\tgame=containerd://' + 'a'.repeat(64) + '=2026-12-25T00:00:00Z \n'
  const pending = 'agent-1\tplayit-agent\tBestEffort\t\n'
  expect(discover(game, pending).slots).toEqual(['game', 'agent-0', 'relay'])
  expect(discover(game, '').slots).toEqual(['game', 'relay'])
  expect(discover(game, undefined).slots).toContain('agent')
  expect(discover(game, pending).ids.get('a'.repeat(64))).toBe('game')
})
it('does not sample the CLI host or use a profile when Pod discovery fails', async () => {
  const calls: string[] = []
  const result = await diagnose(
    '/absent',
    { context: 'absent', performance: 'factory', profileFps: true },
    async (file) => {
      calls.push(file)
      return undefined
    },
  )
  expect(calls).toEqual(['kubectl', 'kubectl'])
  expect(result.data.discovery).toBe('unavailable')
  expect(result.data.tick.state).toBe('unknown')
  expect(result.data.external.state).toBe('unknown')
  expect(result.text.split('\n')).toHaveLength(4)
})
it('keeps latency and warns on partial ICMP replies', () => {
  const ping = pingStats(
    '10 packets transmitted, 8 received, 20% packet loss\nrtt min/avg/max/mdev = 2/8/16/1 ms',
  )
  expect(ping).toEqual({ max: 16, loss: 20 })
  expect(
    summarize({ udp: {} }, { udp: {} }, 10, {}, { gateway: 2, dns: ping.max, loss: { dns: ping.loss } })
      .external.state,
  ).toBe('warning')
})

it('does not count a gateway that ignores ICMP as loss when a target routed through it replies', () => {
  const external = (latency: Parameters<typeof summarize>[4]) =>
    summarize({ udp: {} }, { udp: {} }, 10, {}, latency).external
  const next = '192.0.2.1 dev eth0'
  const hops = { gateway: next, dns: next, tunnel: next }
  const silent = external({ hops, dns: 15, loss: { gateway: 100, dns: 0 } })
  expect(silent.state).toBe('partial')
  expect(silent.max_ms.gateway).toBeUndefined()
  expect(silent.loss_percent).toEqual({ gateway: undefined, dns: 0 })
  expect(JSON.stringify(silent)).not.toContain('192.0.2.1')
  const tunnel = external({ hops, tunnel: 40, loss: { gateway: 100, dns: 100, tunnel: 0 } })
  expect(tunnel.state).toBe('warning')
  expect(tunnel.loss_percent).toEqual({ gateway: undefined, dns: 100, tunnel: 0 })
  expect(external({ hops, dns: 180, loss: { gateway: 100, dns: 0 } }).state).toBe('warning')
  expect(external({ hops, dns: 15, loss: { gateway: 100, dns: 20 } }).state).toBe('warning')
  expect(external({ hops, gateway: 2, dns: 15, loss: { gateway: 30, dns: 0 } }).state).toBe('warning')
  const down = external({ hops, loss: { gateway: 100, dns: 100 } })
  expect(down.state).toBe('warning')
  expect(down.loss_percent).toEqual({ gateway: 100, dns: 100 })
})
it('keeps the loss of a gateway when the replies came over another route', () => {
  const external = (latency: Parameters<typeof summarize>[4]) =>
    summarize({ udp: {} }, { udp: {} }, 10, {}, latency).external
  const loss = { gateway: 100, dns: 0, tunnel: 0 }
  for (const hops of [
    { gateway: '192.0.2.1 dev eth0', dns: '198.51.100.1 dev eth0' },
    { gateway: '192.0.2.1 dev eth0', dns: '192.0.2.1 dev tun0' },
    { gateway: '192.0.2.1 dev eth0' },
    { dns: undefined },
    undefined,
  ]) {
    const result = external({ hops, dns: 15, tunnel: 1, loss })
    expect(result.state).toBe('warning')
    expect(result.loss_percent).toEqual(loss)
  }
})
it('pings the gateway through the interface of the default route', async () => {
  // A VPN routes the address of the local gateway and 1.1.1.1 to itself while the local gateway is down.
  const pings: string[][] = []
  const latency = await probe(async (file, args) => {
    if (file === 'ip')
      return args.includes('show')
        ? 'default via 192.0.2.1 dev eth0 proto dhcp metric 100 \n'
        : '1.1.1.1 dev tun0 src 10.0.0.2 uid 0 \n    cache \n'
    pings.push(args)
    return args.includes('eth0')
      ? '10 packets transmitted, 0 received, 100% packet loss'
      : '10 packets transmitted, 10 received, 0% packet loss\nrtt min/avg/max/mdev = 2/3/5/1 ms'
  })
  expect(pings.find((args) => args.at(-1) === '192.0.2.1')?.join(' ')).toContain('-I eth0')
  expect(pings.find((args) => args.at(-1) === '1.1.1.1')).not.toContain('-I')
  expect(pings).toHaveLength(2)
  const { external } = summarize({ udp: {} }, { udp: {} }, 10, {}, latency)
  expect(external.state).toBe('warning')
  expect(external.loss_percent).toEqual({ gateway: 100, dns: 0 })
})
it('reports nothing about a gateway without a default route', async () => {
  const latency = await probe(async () => undefined, '198.51.100.7')
  expect(summarize({ udp: {} }, { udp: {} }, 10, {}, latency).external.state).toBe('unknown')
})
it('reads the next hop of a route and none for a target on the same link', () => {
  expect(nextHop('default via 192.0.2.1 dev eth0 proto kernel onlink \n')).toBe('192.0.2.1 dev eth0')
  expect(nextHop('1.1.1.1 via 192.0.2.1 dev eth0 src 192.0.2.9 uid 0 \n    cache \n')).toBe(
    '192.0.2.1 dev eth0',
  )
  expect(nextHop('192.0.2.7 dev eth0 src 192.0.2.9 uid 0 \n    cache \n')).toBeUndefined()
  expect(nextHop('1.1.1.1 dev wg0 table 51820 src 10.0.0.2 uid 0 \n')).toBeUndefined()
  expect(nextHop(undefined)).toBeUndefined()
})
it('reads named UDP columns and Linux thread CPU times with parentheses in the name', () => {
  expect(udpErrors('Udp: RcvbufErrors InErrors SndbufErrors NoPorts\nUdp: 3 5 1 999')).toEqual([5, 3, 1])
  expect(udpErrors('Udp: InErrors\nUdp: 0')).toBeUndefined()
  expect(thread('13 (Game) Loop) S 1 2 3 4 5 6 7 8 9 10 111 22 0 0 0 0 0 0 888')).toEqual({
    start: 888,
    ticks: 133,
  })
  expect(pingMax('rtt min/avg/max/mdev = 12.4/18/220.6/12 ms')).toBe(220.6)
  expect(pingMax('100% packet loss')).toBeUndefined()
})
it('marks unavailable data, idle FPS and reset counters as unknown', () => {
  const result = summarize(
    { udp: { game: [5, 1, 3] } },
    { udp: { game: [0, 0, 0] } },
    10,
    { fps: 3, players: 0 },
    {},
  )
  expect(result.tick.state).toBe('unknown')
  expect(result.path.state).toBe('unknown')
  expect(result.external.state).toBe('unknown')
  expect(result.thermal.state).toBe('unknown')
})
it('uses changes over the sampling window and reports all four groups', () => {
  const base = {
    udp: { game: [10, 5, 3], relay: [1, 1, 0] },
    throttled: 9,
    oom: 1,
    thermal: { cpu: 80 },
    threads: { tid: 50 },
    hz: 100,
  }
  const result = summarize(
    base,
    {
      ...base,
      udp: { ...base.udp, game: [11, 5, 3] },
      throttled: 10,
      thermal: { cpu: 85 },
      threads: { tid: 910 },
    },
    10,
    { fps: 30, players: 1 },
    { gateway: 3, dns: 180 },
  )
  expect(result.tick.thread_percent).toBe(86)
  for (const group of Object.values(result)) expect(group.state).toBe('warning')
})
it('does not infer a healthy path from one accessible namespace', () => {
  const base = { udp: { game: [0, 0, 0], relay: undefined } }
  expect(summarize(base, base, 10, { fps: 30, players: 1 }, {}).path.state).toBe('partial')
})
