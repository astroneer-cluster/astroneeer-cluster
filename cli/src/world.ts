import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { connect } from './api.js'
import { failed, serverId, type Receipt } from './contract.js'
import { context } from './deploy.js'
import { messages } from './messages/index.js'
import { activeSave, pickWorld, readWorlds, type Save } from './world-archive.js'
import { check, cluster, kubectl, type Kubectl, type Target, type Tools } from './world-pod.js'

type Api = Pick<ReturnType<typeof connect>, 'read' | 'submit' | 'operation'>
export type Ports = {
  api: () => Api
  note: (text: string) => void
  run?: Kubectl
  now?: () => Date
  pause?: Pause
}
type Pause = (milliseconds: number) => Promise<unknown>
type Pod = Awaited<ReturnType<ReturnType<typeof cluster>['open']>>

// The first start on a slow computer prepares the game for many minutes.
const startLimit = 1500

function backupPath(home: string, name: string, now: Date) {
  const two = (value: number) => String(value).padStart(2, '0')
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  return join(
    home,
    'backup',
    `${name}-${day}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.tar.gz`,
  )
}
const list = (saves: Save[]) => saves.map(({ name, date, size }) => ({ name, date, size }))
const lines = (saves: Save[]) => saves.map((save) => `  ${save.name}  ${save.date}  ${kilobytes(save.size)}`)
const kilobytes = (size: number) => `${Math.ceil(size / 1024)} KB`

/** Quotes a value for the shell when it needs that. */
const quoted = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"

function usable(target: Target, server: string) {
  if (target.state === 'changing') throw Error(messages.world.changing(server))
  return target.state === 'running'
}

type Guard = Tools & { end: () => void }
/**
 * After the first signal the running step fails, and the command cleans up. A second Ctrl+C leaves at once. A terminal
 * that closes can send several SIGHUP, so they do not count.
 */
function guard(context: string, note: Ports['note']): Guard {
  const abort = new AbortController()
  const stop = (name: NodeJS.Signals) => {
    if (abort.signal.aborted) {
      if (name !== 'SIGINT') return
      note(messages.world.abandoned(quoted(context)))
      process.exit(130)
    }
    note(messages.world.interrupting)
    abort.abort()
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const name of signals) process.on(name, stop)
  return {
    note,
    signal: abort.signal,
    end: () => {
      for (const name of signals) process.off(name, stop)
    },
  }
}

async function withPod<T>(opened: Promise<Pod>, use: (pod: Pod) => Promise<T>) {
  const pod = await opened
  try {
    return await use(pod)
  } finally {
    await pod.close()
  }
}

/** Waits until the operation has ended. A lookup may fail for a while, because the API can restart. */
async function ended(
  api: Api,
  server: string,
  receipt: Receipt,
  seconds: number,
  signal: AbortSignal,
  pause: Pause,
) {
  let status: Receipt | undefined = receipt
  for (let left = seconds / 2, lost = 0; left > 0 && lost < 30; left--) {
    if (status && (failed(status.state) || status.state === 'succeeded'))
      return { state: status.state, reason: ('reason' in status && status.reason) || status.state }
    check(signal)
    await pause(2000)
    status = await api.operation(server, receipt.operation_id).catch(() => undefined)
    lost = status ? 0 : lost + 1
  }
  return { state: 'unknown', reason: 'timeout' }
}

/** The status of an answer that means that the request was not accepted, or 0 when nobody knows. */
function refusal(error: unknown) {
  const status = ((error as Error).cause as { status?: unknown } | undefined)?.status
  return [401, 403, 404, 409].find((known) => known === status) ?? 0
}

/** Stops and starts a server and tells what it does, also after a request whose answer got lost. */
function lifecycle(
  kube: ReturnType<typeof cluster>,
  api: Ports['api'],
  server: string,
  options: { context: string },
  { note, signal }: Tools,
  pause: Pause,
) {
  let stopping: 'no' | 'refused' | 'unknown' | 'accepted' = 'no'
  let starting: 'no' | 'accepted' | 'failed' | 'done' = 'no'
  const look = messages.world.look(quoted(options.context))
  const state = () =>
    kube.target(server).then(
      (target) => target.state,
      () => undefined,
    )

  async function standing() {
    // A Pod that runs says nothing about a game that failed to start.
    if (starting === 'failed') return look
    if (starting === 'accepted') return messages.world.restarting(server)
    const found = await state()
    if (found === 'stopped') return messages.world.isStopped(server)
    return found === 'running' ? messages.world.isRunning(server) : look
  }

  /**
   * Asks every two seconds. The key makes sure that a request whose answer got lost counts once. To bring the server
   * back, it goes on after Ctrl+C and as long as the router refuses the start because the stop is still going on.
   */
  async function request(what: 'start' | 'stop', back = false) {
    const key = randomUUID()
    let busy = 90
    let told = ''
    for (let left = back && stopping === 'accepted' ? busy : 5; ; await pause(2000)) {
      if (what === 'stop') check(signal)
      try {
        const hint = `astroctl ${what} ${server} --wait`
        const receipt = await api().submit(server, what, { key }, undefined, hint)
        if (what === 'start') starting = 'accepted'
        return receipt
      } catch (error) {
        const status = refusal(error)
        if (what === 'stop' && !status) stopping = 'unknown'
        const text =
          back && (status === 409 ? messages.world.waiting(server) : messages.world.retrying(server))
        if (text && text !== told) note(text)
        told = text || told
        if (back && status === 409) busy--
        else left--
        if (!left || !busy) throw error
      }
    }
  }

  return {
    standing,

    async stop() {
      stopping = 'refused'
      const receipt = await request('stop')
      stopping = 'accepted'
      const last = await ended(api(), server, receipt, 600, signal, pause)
      if (last.state !== 'succeeded') throw Error(messages.world.notStopped(server, last.reason))
      for (let left = 30; (await kube.target(server)).state !== 'stopped'; left--) {
        if (!left) throw Error(messages.world.changing(server))
        check(signal)
        await pause(2000)
      }
    },

    async start() {
      const last = await ended(api(), server, await request('start'), startLimit, signal, pause)
      starting = last.state === 'succeeded' ? 'done' : 'failed'
      if (starting === 'failed') throw Error(messages.world.notStarted(server, last.reason))
    },

    /** Brings a server back that this command stopped, and says what became of it. */
    async startAgain() {
      if (stopping === 'no') return ''
      const unsure = async () => [...new Set([await standing(), look])].join(' ')
      if (stopping === 'refused') return unsure()
      try {
        await request('start', true)
      } catch {
        return stopping === 'accepted' ? standing() : unsure()
      }
      return standing()
    },

    /** Waits until the server reports this save as the active one. */
    async active(name: string) {
      for (let left = 30; ; left--) {
        const saves = await api()
          .read(server, 'saves')
          .catch(() => undefined)
        const found = saves?.game_list.find((save) => save.name === name)
        if (found && saves?.active_save_name === name) return found
        if (!left) throw Error(messages.world.notLoaded(name))
        check(signal)
        await pause(2000)
      }
    },
  }
}

export type BackupOptions = { context: string; file?: string; save?: boolean }
export async function backupWorld(home: string, server: string, options: BackupOptions, ports: Ports) {
  const { note, run = kubectl, now = () => new Date(), pause = delay } = ports
  serverId(server)
  const file = resolve(options.file ?? backupPath(home, server, now()))
  const kube = cluster(context(options.context), run)
  if (existsSync(file)) throw Error(messages.world.exists(file))
  const target = await kube.target(server)
  const running = usable(target, server)
  const saved = running && options.save !== false
  const life = guard(options.context, note)
  let result: Awaited<ReturnType<Pod['archive']>>
  try {
    if (saved) {
      note(messages.world.saving(server))
      let reason: string
      try {
        const api = ports.api()
        const receipt = await api.submit(server, 'actions', {}, { type: 'save_world' })
        const last = await ended(api, server, receipt, 120, life.signal, pause)
        // A world that was saved before always ends this way: a new save exists, requested or automatic.
        reason = last.state === 'succeeded' || last.reason === 'save_could_be_automatic' ? '' : last.reason
      } catch (error) {
        check(life.signal)
        reason = (error as Error).message
      }
      if (reason) throw Error(messages.world.save(reason))
    }
    note(messages.world.copying)
    result = await withPod(kube.open(server, false, target.node, life), (pod) => pod.archive(file, true))
  } finally {
    life.end()
  }
  const { size, sha256, saves } = result
  const data = {
    mode: 'backup',
    server,
    context: options.context,
    file,
    size,
    sha256,
    saved,
    saves: list(saves),
  }
  const text = [
    messages.world.written(file, kilobytes(size)),
    messages.world.savedGames,
    ...lines(saves),
    messages.world.keep,
  ].join('\n')
  return { data, text }
}

const same = (a: Save[], b: Save[]) =>
  a.length === b.length && a.every((x) => b.some((y) => x.file === y.file && x.sha256 === y.sha256))

export type RestoreOptions = { context: string; file: string; from?: string; apply?: boolean }
export async function restoreWorld(home: string, server: string, options: RestoreOptions, ports: Ports) {
  const { note, run = kubectl, now = () => new Date(), pause = delay } = ports
  serverId(server)
  const file = resolve(options.file)
  const kube = cluster(context(options.context), run)
  const world = pickWorld(await readWorlds(file, options.from ?? server), server, options.from)
  const active = activeSave(world)
  const target = await kube.target(server)
  const running = usable(target, server)
  if (target.others.length) throw Error(messages.world.mounted(target.others.join(', ')))
  let players: number | null = 0
  let online = ''
  if (running)
    try {
      players = (await ports.api().read(server, 'players')).length
      if (players) online = messages.world.players(String(players))
    } catch (error) {
      players = null
      online = messages.world.playersUnknown((error as Error).message, server)
    }
  const plan = {
    mode: 'restore',
    server,
    context: options.context,
    file,
    source: world.folder,
    saves: list(world.saves),
    active: active.name,
    running,
    players,
  }
  if (!options.apply)
    return {
      data: { ...plan, applied: false, next: messages.world.preview },
      text: [
        messages.world.contains(file, world.server),
        ...lines(world.saves),
        messages.world.loads(active.name, active.date),
        running ? messages.world.planRunning(server) : messages.world.planStopped(server),
        ...(online ? [online] : []),
        messages.world.preview,
      ].join('\n'),
    }
  if (online) throw Error(online)

  const life = guard(options.context, note)
  let kept = ''
  let back = ''
  let state = 'unchanged'

  const game = lifecycle(kube, ports.api, server, options, life, pause)

  try {
    try {
      if (running) {
        note(messages.world.stopping(server))
        await game.stop()
      }
      note(messages.world.copying)
      await withPod(kube.open(server, true, undefined, life), async (pod) => {
        await pod.prepare()
        const previous = await pod.archive(backupPath(home, server + '-before-restore', now()), false)
        kept = previous.file
        note(messages.world.kept(kept))
        // After an earlier run got this far, the world before the restore is in the file of that run.
        if (same(previous.saves, world.saves)) note(messages.world.already)
        else if (previous.saves.length)
          back = messages.world.back(
            `astroctl restore ${server} --context ${quoted(options.context)} --file ${quoted(kept)} --apply`,
          )
        await pod.stage(await pod.upload(world.saves, active.name))
        // Nothing can lock the server, so look again right before and after the replacement.
        const latest = await kube.target(server)
        if (latest.state !== 'stopped' || latest.others.length) throw Error(messages.world.started(server))
        check(life.signal)
        note(messages.world.replacing)
        const result = await pod.commit()
        state = result.state
        if (state === 'unchanged') throw Error(messages.world.replace(result.reason))
        if (state !== 'restored') throw Error(messages.world.uncertain)
        const after = await kube.target(server).catch(() => undefined)
        if (after && after.state !== 'stopped') throw Error(messages.world.startedLate(server))
      })
    } catch (error) {
      const text = [(error as Error).message]
      if (state === 'unchanged') {
        text.push(messages.world.unchanged)
        text.push(await game.startAgain())
      } else {
        if (state === 'restored') text.push(messages.world.restoredOnly, await game.standing())
        text.push(back)
      }
      throw Error(text.filter(Boolean).join(' '))
    }

    let reported = ''
    if (running) {
      note(messages.world.starting(server))
      try {
        await game.start()
        const { name, date } = await game.active(active.name)
        reported = messages.world.reports(name, date)
      } catch (error) {
        const text = [(error as Error).message, messages.world.restoredOnly, await game.standing(), back]
        throw Error(text.filter(Boolean).join(' '))
      }
    }
    return {
      data: { ...plan, applied: true, previous: kept, next: back },
      text: [
        messages.world.restored(server, active.name, active.date),
        reported || messages.world.startNext(server),
        back,
      ]
        .filter(Boolean)
        .join('\n'),
    }
  } finally {
    life.end()
  }
}
