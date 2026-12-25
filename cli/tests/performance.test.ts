import { it, expect } from 'vitest'
import { udpErrors, thread, summarize, pingMax, diagnose, discover, pingStats } from '../src/performance.js'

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

it('does not count a gateway that ignores ICMP as loss when a target behind it replies', () => {
  const external = (latency: Parameters<typeof summarize>[4]) =>
    summarize({ udp: {} }, { udp: {} }, 10, {}, latency).external
  const silent = external({ dns: 15, loss: { gateway: 100, dns: 0 } })
  expect(silent.state).toBe('partial')
  expect(silent.max_ms.gateway).toBeUndefined()
  expect(silent.loss_percent).toEqual({ gateway: undefined, dns: 0 })
  expect(external({ dns: undefined, tunnel: 40, loss: { gateway: 100, dns: 100, tunnel: 0 } })).toMatchObject(
    {
      state: 'warning',
      loss_percent: { gateway: undefined, dns: 100 },
    },
  )
  expect(external({ dns: 180, loss: { gateway: 100, dns: 0 } }).state).toBe('warning')
  expect(external({ dns: 15, loss: { gateway: 100, dns: 20 } }).state).toBe('warning')
  expect(external({ gateway: 2, dns: 15, loss: { gateway: 30, dns: 0 } }).state).toBe('warning')
  expect(external({ loss: { gateway: 100, dns: 100 } })).toMatchObject({
    state: 'warning',
    loss_percent: { gateway: 100, dns: 100 },
  })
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
