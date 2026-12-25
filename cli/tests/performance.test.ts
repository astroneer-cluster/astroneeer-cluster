import { it, expect } from 'vitest'
import { udpErrors, thread, summarize, pingMax } from '../src/performance.js'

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
