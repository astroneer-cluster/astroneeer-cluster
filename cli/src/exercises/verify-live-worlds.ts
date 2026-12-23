import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util'
import { readFileSync } from 'node:fs'
import { Command, Option } from 'commander'
import { serverId } from '../contract.js'
import { Management, addCredentials, type Credentials } from './management-client.js'

const steps = ['baseline', 'stopped', 'control-restarted', 'restarted', 'replaced']
const servers = 'astro-servers',
  router = 'astro-router'
const instance = 'app.kubernetes.io/instance',
  registration = 'games.astroneer-cluster.github.io/registration-uid'
const outcomes = new Map<string, [boolean, boolean]>([
  ['Network configuration looks good', [true, true]],
  ['The server can be reached locally, but not from outside of the local network', [true, false]],
  ['The Server is not accessible from the local network', [false, true]],
  ['The Server is completely unreachable', [false, false]],
])
const now = () => new Date().toISOString()
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message)
}
function timestamp(value: string) {
  const time = Date.parse(value)
  check(
    Number.isFinite(time) && /(?:Z|[+-]\d\d:\d\d)$/.test(value),
    'Missing or unzoned observation timestamp',
  )
  return time
}

// Only the last launch attempt in this container can establish current evidence.
export function launcher(logs: string, started: string) {
  const start = timestamp(started)
  let checking: number | null = null,
    result: string | null = null,
    launch: string | null = null,
    playfab: string | null = null
  let local: boolean | null = null,
    external: boolean | null = null
  for (const line of logs.split(/\r?\n/)) {
    const clean = stripVTControlCharacters(line).trim()
    const space = clean.indexOf(' ')
    if (space < 0) continue
    const at = clean.slice(0, space),
      message = clean.slice(space + 1)
    let seen: number
    try {
      seen = timestamp(at)
    } catch {
      continue
    }
    if (seen < start || /rcon/i.test(message)) continue
    if (message.endsWith('Checking Network Configuration...')) {
      checking = seen
      result = local = external = launch = playfab = null
    } else if (message.endsWith('Preparing to start the Dedicated Server...')) {
      launch = at
      playfab = null
      if (checking === null || !result || timestamp(result) < checking || timestamp(result) > seen)
        result = local = external = null
      checking = null
    } else if (checking !== null) {
      for (const [text, [inside, outside]] of outcomes)
        if (message.endsWith(text)) {
          result = at
          local = inside
          external = outside
          break
        }
    } else if (launch && message.includes('Dedicated Server ready!') && seen >= timestamp(launch))
      playfab = at
  }
  if (!launch) result = local = external = null
  return {
    network_at: local && external ? result : null,
    network_result_at: result,
    local_udp: local,
    external_udp: external,
    launch_at: launch,
    playfab_at: playfab,
  }
}

export function onlineCount(players: unknown, reported: unknown) {
  check(Array.isArray(players), 'Missing player list')
  const ids = new Set<string>()
  for (const player of players) {
    if (!player || typeof player !== 'object' || Array.isArray(player)) return null
    const flags = ['in_game', 'inGame', 'online']
      .filter((k) => Object.hasOwn(player, k))
      .map((k) => player[k])
    if (flags.some((v) => typeof v !== 'boolean') || new Set(flags).size > 1) return null
    if (flags.includes(false)) continue
    if (typeof player.id !== 'string' || !player.id.trim() || ids.has(player.id)) return null
    ids.add(player.id)
  }
  return reported === ids.size ? ids.size : null
}
export function settings(server: string, status: any, active: string, started: string, at: string) {
  const { local, world, access } = status
  check(
    status.server_id === server &&
      local?.state === 'ready' &&
      local.udp_bound === true &&
      local.rcon_responded === true &&
      local.checked_at &&
      active?.trim() &&
      world?.name === active,
    server + ' needs a ready checker and matching active world',
  )
  const checked = timestamp(local.checked_at),
    age = timestamp(at) - checked
  check(
    timestamp(started) < checked && age >= 0 && age <= 30000,
    server + ' has a stale or mismatched observation',
  )
  check(
    status.server_name &&
      world.max_players &&
      typeof access?.has_password === 'boolean' &&
      typeof access?.whitelist_only === 'boolean' &&
      Object.hasOwn(world, 'creative_mode'),
    server + ' access or world settings unavailable',
  )
  return {
    server_name: status.server_name,
    world: active,
    max_players: world.max_players,
    has_password: access.has_password,
    whitelist_only: access.whitelist_only,
    creative_mode: world.creative_mode,
  }
}
export function savePath(entries: readonly { name: string; date: string }[], marker: string) {
  const matches = entries.filter((entry) => entry.name === marker)
  check(
    matches.length === 1 &&
      /^[^/\\$\x00-\x1f]+$/.test(marker) &&
      /^\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d$/.test(matches[0].date),
    'Expected one named save with a valid dedicated-server timestamp',
  )
  return '/saved/SaveGames/' + marker + '$' + matches[0].date + '.savegame'
}
type Game = { pod_uid: string; started_at: string; container_id: string; image: string }
type World = { server: string; claim_uid: string; volume: string; workload_uid: string; game: Game | null }
export function workload(
  server: string,
  sts: any,
  claim: any,
  pods: any[],
  service: any,
  stopped: boolean,
): World {
  for (const obj of [sts, claim, service, ...pods])
    check(obj?.metadata && !obj.metadata.deletionTimestamp, server + ' resource missing or terminating')
  check(
    isDeepStrictEqual(sts.spec.persistentVolumeClaimRetentionPolicy, {
      whenDeleted: 'Retain',
      whenScaled: 'Retain',
    }) &&
      claim.status.phase === 'Bound' &&
      claim.metadata.name === 'saved-' + server + '-0',
    server + ' storage is not retained and bound',
  )
  check(
    pods.length === sts.spec.replicas && pods.length === Number(!stopped),
    server + ' unexpected Pod count',
  )
  const result: World = {
    server,
    workload_uid: sts.metadata.uid,
    claim_uid: claim.metadata.uid,
    volume: claim.spec.volumeName,
    game: null,
  }
  if (stopped) return result
  const [pod] = pods,
    meta = pod.metadata
  const expected: Record<string, string> = { [instance]: server, 'app.kubernetes.io/name': 'astroneer-game' }
  const uid = sts.metadata.labels?.[registration]
  if (uid) {
    expected[registration] = uid
    check(claim.metadata.labels?.[registration] === uid, 'Claim registration mismatch')
  }
  check(
    meta.name === server + '-0' &&
      Object.entries(expected).every(([k, v]) => meta.labels[k] === v) &&
      meta.ownerReferences?.some(
        (ref: any) =>
          ref.controller === true && ref.kind === 'StatefulSet' && ref.uid === result.workload_uid,
      ),
    server + ' Pod owner mismatch',
  )
  check(
    isDeepStrictEqual(service.spec.selector, expected) &&
      service.spec.publishNotReadyAddresses === true &&
      service.spec.ports.some((p: any) => p.protocol === 'UDP' && p.targetPort === 'game'),
    server + ' pre-ready UDP Service mismatch',
  )
  check(
    pod.spec.volumes.some(
      (v: any) => v.name === 'saved' && v.persistentVolumeClaim?.claimName === claim.metadata.name,
    ),
    server + ' saved volume mismatch',
  )
  for (const [name, path] of [
    ['game', '/astrotux/AstroneerServer/Astro/Saved'],
    ['checker', '/saved'],
  ]) {
    check(
      pod.spec.containers.some(
        (c: any) =>
          c.name === name &&
          c.volumeMounts.some(
            (m: any) =>
              m.name === 'saved' &&
              m.subPath === 'world' &&
              m.mountPath === path &&
              (m.readOnly ?? false) === (name === 'checker'),
          ),
      ),
      server + ' ' + name + ' saved mount mismatch',
    )
  }
  const statuses = pod.status.containerStatuses.filter((c: any) => c.name === 'game')
  const [game] = statuses
  check(
    statuses.length === 1 && meta.uid && game?.state?.running?.startedAt && game.containerID && game.imageID,
    'Game instance is not running',
  )
  result.game = {
    pod_uid: meta.uid,
    started_at: game.state.running.startedAt,
    container_id: game.containerID,
    image: game.imageID,
  }
  return result
}

type Observation = Awaited<ReturnType<typeof observeGame>>
type ObservedWorld = Omit<World, 'game'> & { game: Observation | null }
type Evidence = {
  cluster_uid: string
  control_uid: string
  worlds: ObservedWorld[]
  step: string
  before_stop?: Observation
}
export function compare(current: Evidence, previous: Evidence | null) {
  const step = current.step
  check(steps.includes(step) && current.worlds.length === 2, 'Unknown observation step or world count')
  const [a, b] = current.worlds
  for (const key of ['server', 'claim_uid', 'volume', 'workload_uid'] as const)
    check(a[key] && b[key] && a[key] !== b[key], 'Missing or shared ' + key)
  const stopped = ['stopped', 'control-restarted'].includes(step)
  check(b.game && !!a.game !== stopped, 'Unexpected game state')
  if (a.game)
    for (const key of ['pod_uid', 'sha256'] as const)
      check(a.game[key] !== b.game[key], 'Worlds share ' + key)
  if (step === 'baseline') {
    check(previous === null, 'Baseline takes no previous snapshot')
    return
  }
  check(
    previous &&
      previous.cluster_uid === current.cluster_uid &&
      previous.step === steps[steps.indexOf(step) - 1],
    'Wrong cluster or previous step',
  )
  if (step === 'control-restarted')
    check(previous.control_uid !== current.control_uid, 'Control Pod did not change')
  for (const [i, world] of current.worlds.entries()) {
    const old = previous.worlds[i]
    for (const key of ['server', 'workload_uid', 'claim_uid', 'volume'] as const)
      check(world[key] === old[key], `Changed ${key} for ${world.server}`)
    const before = old.game ?? (i === 0 ? previous.before_stop : undefined)
    check(before, 'Missing previous game evidence')
    if (!world.game) {
      current.before_stop = before
      continue
    }
    for (const key of ['settings', 'marker', 'sha256'] as const)
      check(isDeepStrictEqual(world.game[key], before[key]), `Changed ${key} for ${world.server}`)
    for (const key of ['pod_uid', 'container_id'] as const)
      check((world.game[key] === before[key]) === (i === 1), `Unexpected ${key} for ${world.server}`)
  }
}
type Reader = Pick<Management, 'operator' | 'request'>
export async function observeGame(
  command: string[],
  client: Reader,
  server: string,
  game: Game,
  marker: string,
  controller: string,
  kubectl: (cmd: string[], ...args: string[]) => string,
  clock = now,
) {
  const read = async (route: string) =>
    (await client.request('GET', `/api/${server}/${route}`, 200, client.operator))[0]
  const started = game.started_at
  const ready = kubectl(
    command,
    '-n',
    router,
    'exec',
    controller,
    '-c',
    'control',
    '--',
    '/usr/local/bin/astro-router',
    'check-readiness',
    server,
    game.pod_uid,
    started,
  )
  check(ready.trim() === 'ready', server + ' failed the current-instance readiness probe')
  const status = await read('status'),
    players = await read('players'),
    saves = await read('saves')
  const current = settings(server, status, saves.active_save_name, started, clock())
  const count = onlineCount(players, status.world.online_players)
  const path = savePath(saves.game_list, marker)
  const digest = kubectl(
    command,
    '-n',
    servers,
    'exec',
    server + '-0',
    '-c',
    'checker',
    '--',
    'sha256sum',
    '--',
    path,
  ).split(/\s+/)[0]
  check(/^[0-9a-f]{64}$/.test(digest), 'Missing save checksum')
  const logs = kubectl(
    command,
    '-n',
    servers,
    'logs',
    server + '-0',
    '-c',
    'game',
    '--timestamps',
    '--since-time=' + started,
  )
  return {
    ...game,
    settings: current,
    checked_at: status.local.checked_at,
    players: count,
    marker,
    sha256: digest,
    launcher: launcher(logs, started),
  }
}
type Selection = { server: string[]; marker: string[]; step: string; kubeSystemUid: string }
type Sources = {
  controller: () => { uid: string; name: string }
  inspect: (server: string) => World
  observe: (server: string, game: Game, marker: string, controller: string) => Promise<Observation>
}
export async function snapshot(args: Selection, sources: Sources) {
  const control = sources.controller()
  const initial = args.server.map((server) => sources.inspect(server))
  const worlds: ObservedWorld[] = []
  for (const [i, world] of initial.entries()) {
    const game = world.game
      ? await sources.observe(world.server, world.game, args.marker[i], control.name)
      : null
    worlds.push({ ...world, game })
  }
  for (const world of initial)
    check(isDeepStrictEqual(sources.inspect(world.server), world), 'Game instance changed during observation')
  check(sources.controller().uid === control.uid, 'Controller changed during observation')
  return {
    cluster_uid: args.kubeSystemUid,
    control_uid: control.uid,
    step: args.step,
    observed_at: now(),
    worlds,
    manual_evidence_required: [
      'gameplay restoration',
      'external UDP and relay path',
      'concurrent PlayFab and Steam sessions',
      'first packet and retries',
    ],
  }
}
export async function main(argv: string[]) {
  const args = addCredentials(new Command().name('verify-live-worlds'))
    .requiredOption('--context <name>')
    .requiredOption('--kube-system-uid <uid>')
    .requiredOption('--server <names...>', 'Exactly two server IDs')
    .requiredOption('--marker <names...>', 'One save marker per server')
    .addOption(new Option('--step <name>').choices(steps).default('baseline'))
    .option('--compare <file>', 'JSON from preceding step')
    .parse(argv, { from: 'user' })
    .opts<Credentials & Selection & { context: string; compare?: string }>()
  check(
    args.context.trim() &&
      !args.context.startsWith('-') &&
      args.server.length === 2 &&
      new Set(args.server.map(serverId)).size === 2 &&
      args.marker.length === 2,
    'Provide a test context and two distinct valid server IDs and markers',
  )
  check((args.step === 'baseline') === !args.compare, 'Provide --compare for every step after baseline')
  const previous = args.compare ? JSON.parse(readFileSync(args.compare, 'utf8')) : null
  const command = ['kubectl', '--context', args.context]
  const { members, resource, kubectl, forwardedIngress } = await import('./verify-provisioning.js')
  const uid = kubectl(command, 'get', 'namespace', 'kube-system', '-o', 'jsonpath={.metadata.uid}')
  check(uid && uid === args.kubeSystemUid, 'Unexpected cluster UID')
  const current = await forwardedIngress(command, async (port) => {
    const client = new Management(args, '127.0.0.1', port)
    return snapshot(args, {
      controller() {
        const pods = members(command, router, 'pods', 'app.kubernetes.io/name=astro-router-control')
        check(
          pods.length === 1 &&
            pods[0].metadata.uid &&
            !pods[0].metadata.deletionTimestamp &&
            pods[0].status.conditions.some((c: any) => c.type === 'Ready' && c.status === 'True'),
          'Expected a single ready controller',
        )
        return pods[0].metadata
      },
      inspect(server) {
        const get = (kind: string, name: string) => resource(command, servers, kind, name)
        const stopped = server === args.server[0] && ['stopped', 'control-restarted'].includes(args.step)
        return workload(
          server,
          get('statefulset', server),
          get('pvc', 'saved-' + server + '-0'),
          members(command, servers, 'pods', instance + '=' + server),
          get('service', server + '-game'),
          stopped,
        )
      },
      observe: (server, game, marker, controller) =>
        observeGame(command, client, server, game, marker, controller, kubectl),
    })
  })
  compare(current, previous)
  console.log(JSON.stringify(current, null, 2))
}
