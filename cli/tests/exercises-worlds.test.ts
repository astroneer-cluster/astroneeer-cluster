import { expect, it } from 'vitest'
import {
  launcher,
  onlineCount,
  settings,
  savePath,
  workload,
  compare,
  observeGame,
  snapshot,
} from '../src/exercises/verify-live-worlds.js'
const start = '2026-12-20T12:00:00Z'
const checked = '2026-12-20T12:01:12Z'
const logs = `2026-12-20T12:00:02Z INFO Checking Network Configuration...
2026-12-20T12:00:04Z INFO Network configuration looks good
2026-12-20T12:00:05Z INFO Preparing to start the Dedicated Server...
2026-12-20T12:01:09Z INFO Dedicated Server ready! Took 60 seconds to register
`
it.each([
  ['Network configuration looks good', true, true],
  ['The server can be reached locally, but not from outside of the local network', true, false],
  ['The Server is not accessible from the local network', false, true],
  ['The Server is completely unreachable', false, false],
])('separates local and external UDP after ANSI stripping for %s', (message, local, external) => {
  const seen = '2026-12-20T12:00:04.123456789Z'
  const text = logs.replace(
    logs.split('\n')[1],
    seen +
      ' [INFO] \x1b[97m' +
      message +
      '\x1b[0m\n2026-12-20T12:00:04.88Z INFO RCON Network configuration looks good',
  )
  expect(launcher(text, start)).toMatchObject({
    network_result_at: seen,
    local_udp: local,
    external_udp: external,
    network_at: local && external ? seen : null,
  })
})
it('uses the last launch and an ordered UDP check within the current container only', () => {
  expect(launcher(logs, start)).toMatchObject({
    network_at: '2026-12-20T12:00:04Z',
    playfab_at: '2026-12-20T12:01:09Z',
  })
  for (const bad of [
    logs.replace('INFO Network', 'INFO \x1b[97mRCON\x1b[0m Network'),
    logs.replace('12:00:04', '11:00:04'),
    logs.replace('12:00:04', '12:00:06'),
    logs.replace('Checking Network', 'Skipped Network'),
  ])
    expect(launcher(bad, start).network_at).toBeNull()
  const empty = launcher('', start)
  expect(Object.values(empty).every((v) => v === null)).toBe(true)
  expect(
    launcher(
      logs +
        '2026-12-20T12:02:02+00:00 INFO Checking Network Configuration...\nnot-a-timeZ INFO Dedicated Server ready!\n',
      start,
    ),
  ).toEqual(empty)
  expect(launcher(logs, '2026-12-20T12:01:10Z')).toEqual(empty)
  expect(
    launcher(logs + '2026-12-20T12:10:10Z INFO Preparing to start the Dedicated Server...\n', start),
  ).toMatchObject({ network_at: null, playfab_at: null })
})
it('reports ambiguous sessions as unknown', () => {
  expect(onlineCount([{ id: 'gone', inGame: false }], 0)).toBe(0)
  expect(onlineCount([], 0)).toBe(0)
  for (const [entries, count] of [
    [[{ id: 'one' }, { id: 'one' }], 2],
    [[{ id: 'one', in_game: false, inGame: true }], 0],
    [[{ id: 'one', online: 'false' }], 1],
    [[{ id: 'one' }], null],
    [[null], 1],
  ])
    expect(onlineCount(entries, count)).toBeNull()
})
const status = {
  server_id: 'a',
  server_name: 'Game',
  world: { max_players: 4, name: 'My Base', creative_mode: false, online_players: 1 },
  access: { has_password: true, whitelist_only: false },
  local: { state: 'ready', udp_bound: true, rcon_responded: true, checked_at: '2026-12-20T12:01:10Z' },
}
it('requires a fresh positive check and matching active save', () => {
  expect(settings('a', status, 'My Base', start, checked)).toMatchObject({
    max_players: 4,
    server_name: 'Game',
  })
  for (const change of [
    { udp_bound: false },
    { rcon_responded: false },
    { checked_at: start },
    { checked_at: '2026-12-20T12:00:39Z' },
    { checked_at: '2026-12-20T12:01:13Z' },
  ])
    expect(() =>
      settings('a', { ...status, local: { ...status.local, ...change } }, 'My Base', start, checked),
    ).toThrow()
  expect(() => settings('a', status, 'other', start, checked)).toThrow()
})
const save = { name: 'My Base', date: '2026.12.20-16.12.03' }
it('hashes only an unambiguous local save', () => {
  expect(savePath([save], 'My Base')).toBe('/saved/SaveGames/My Base$2026.12.20-16.12.03.savegame')
  for (const [entries, name] of [
    [[], 'X'],
    [[save, save], 'My Base'],
    [[{ ...save, name: '../X' }], '../X'],
    [[{ ...save, date: '../../X' }], 'My Base'],
  ] as const)
    expect(() => savePath(entries, name)).toThrow()
})
function sample(step: string, a: string | null, control = 'c1'): any {
  function world(name: string, pod: string | null) {
    return {
      server: name,
      claim_uid: name + '-claim',
      volume: name + '-volume',
      workload_uid: name + '-sts',
      game: pod
        ? {
            pod_uid: pod,
            started_at: start,
            container_id: 'container-' + pod,
            settings: { max_players: 4 },
            marker: name,
            sha256: name.repeat(64),
          }
        : null,
    }
  }
  return { step, cluster_uid: 'cluster', control_uid: control, worlds: [world('a', a), world('b', 'b1')] }
}
it('requires controller replacement and two successive game Pod replacements', () => {
  let previous = null
  for (const current of [
    sample('baseline', 'a1'),
    sample('stopped', null),
    sample('control-restarted', null, 'c2'),
    sample('restarted', 'a2', 'c2'),
    sample('replaced', 'a3', 'c2'),
  ]) {
    compare(current, previous)
    previous = current
  }
  expect(() => compare(sample('replaced', 'a2', 'c2'), sample('restarted', 'a2', 'c2'))).toThrow()
  expect(() => compare(sample('control-restarted', null), sample('stopped', null))).toThrow()
})
it('rejects mixed evidence, shared storage and a peer replacement', () => {
  for (const key of ['claim_uid', 'volume', 'workload_uid']) {
    const base = sample('baseline', 'a1')
    base.worlds[1][key] = base.worlds[0][key]
    expect(() => compare(base, null)).toThrow()
  }
  const previous = sample('restarted', 'a2')
  for (const change of [
    { settings: {} },
    { sha256: 'c'.repeat(64) },
    { pod_uid: 'b2' },
    { container_id: 'restarted' },
  ]) {
    const current = sample('replaced', 'a3')
    Object.assign(current.worlds[1].game, change)
    expect(() => compare(current, previous)).toThrow()
  }
  for (const key of ['cluster_uid', 'step'])
    expect(() => compare({ ...sample('replaced', 'a3'), [key]: 'wrong' }, previous)).toThrow()
})
it('rejects a wrong saved mount, ambiguous Pods, unexpected replicas or wrong PVC', () => {
  const labels = { 'app.kubernetes.io/name': 'astroneer-game', 'app.kubernetes.io/instance': 'a' }
  const claim = {
    metadata: { uid: 'uid-a', name: 'saved-a-0' },
    status: { phase: 'Bound' },
    spec: { volumeName: 'vol-a' },
  }
  const retention = { whenDeleted: 'Retain', whenScaled: 'Retain' }
  const sts = {
    metadata: { uid: 'sts-a' },
    spec: { replicas: 1, persistentVolumeClaimRetentionPolicy: retention },
  }
  const pod = {
    metadata: {
      uid: 'pod-a',
      labels,
      name: 'a-0',
      ownerReferences: [{ uid: 'sts-a', kind: 'StatefulSet', controller: true }],
    },
    spec: {
      volumes: [{ name: 'saved', persistentVolumeClaim: { claimName: 'saved-a-0' } }],
      containers: [
        {
          name: 'game',
          volumeMounts: [
            { name: 'saved', subPath: 'world', mountPath: '/astrotux/AstroneerServer/Astro/Saved' },
          ],
        },
        {
          name: 'checker',
          volumeMounts: [{ name: 'saved', subPath: 'world', readOnly: true, mountPath: '/saved' }],
        },
      ],
    },
    status: {
      containerStatuses: [
        { name: 'game', containerID: 'one', imageID: 'image', state: { running: { startedAt: start } } },
      ],
    },
  }
  const service = {
    metadata: {},
    spec: {
      selector: labels,
      publishNotReadyAddresses: true,
      ports: [{ protocol: 'UDP', targetPort: 'game', port: 8777 }],
    },
  }
  const inspect = (pods: unknown[], stopped = false) => workload('a', sts, claim, pods, service, stopped)
  expect(inspect([pod]).game?.pod_uid).toBe('pod-a')
  const wrong = structuredClone(pod)
  wrong.spec.containers[1].volumeMounts[0].subPath = 'other'
  for (const list of [[wrong], [pod, pod], []]) expect(() => inspect(list)).toThrow()
  expect(() => inspect([pod], true)).toThrow()
  sts.spec.replicas = 0
  expect(inspect([], true).game).toBeNull()
  expect(() => inspect([pod], true)).toThrow()
  sts.spec.replicas = 1
  pod.spec.volumes[0].persistentVolumeClaim.claimName = 'saved-b-0'
  expect(() => inspect([pod])).toThrow()
})
it('uses a current-instance readiness probe without leaking player names or logs', async () => {
  const reads: Record<string, any> = {
    status: structuredClone(status),
    saves: { active_save_name: 'My Base', game_list: [save] },
    players: [
      { id: 'private-id', name: 'private-name' },
      { id: 'old', in_game: false },
      { id: 'gone', inGame: false },
    ],
  }
  const client = {
    operator: 'private',
    async request(method: string, path: string) {
      expect(method).toBe('GET')
      return [reads[path.split('/').at(-1)!], undefined] as [any, undefined]
    },
  }
  function read(_command: string[], ...args: string[]) {
    if (args.includes('logs')) return logs + 'private-log\n'
    if (args.includes('check-readiness'))
      return args.slice(-3).join(',') === 'a,pod-a,' + start ? 'ready\n' : 'not ready\n'
    if (args.includes('sha256sum')) return 'a'.repeat(64) + '  filename\n'
    throw Error('unexpected command')
  }
  const observe = (uid: string) =>
    observeGame(
      [],
      client,
      'a',
      { pod_uid: uid, started_at: start, container_id: 'one', image: 'image' },
      'My Base',
      'controller',
      read,
      () => checked,
    )
  const result = await observe('pod-a')
  expect(JSON.stringify(result)).not.toContain('private')
  expect(result).toMatchObject({ players: 1, sha256: 'a'.repeat(64) })
  reads.status.world.online_players = 0
  expect((await observe('pod-a')).players).toBeNull()
  await expect(observe('wrong')).rejects.toThrow()
})
it('rechecks the stopped peer after observing the running game', async () => {
  const prev = sample('stopped', null)
  let observed = false
  await expect(
    snapshot(
      { server: ['a', 'b'], marker: ['a', 'b'], step: 'stopped', kubeSystemUid: 'lab' },
      {
        controller: () => ({ name: 'control', uid: 'one' }),
        inspect: (server) =>
          server === 'b' ? prev.worlds[1] : observed ? sample('restarted', 'a2').worlds[0] : prev.worlds[0],
        observe: async () => {
          observed = true
          return prev.worlds[1].game
        },
      },
    ),
  ).rejects.toThrow(/changed during observation/)
})
