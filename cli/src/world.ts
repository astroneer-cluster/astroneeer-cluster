import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { connect } from './api.js'
import { failed, serverId } from './contract.js'
import { context } from './deploy.js'
import { messages } from './messages/index.js'
import { activeSave, pickWorld, readWorlds, type Save } from './world-archive.js'
import { cluster, kubectl, type Kubectl, type Target, type Tools } from './world-pod.js'

type Api = Pick<ReturnType<typeof connect>, 'read' | 'submit' | 'operation'>
export type Ports = {
  api: () => Api
  note: (text: string) => void
  run?: Kubectl
  now?: () => Date
  pause?: (milliseconds: number) => Promise<unknown>
}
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

/** Runs the steps with a helper Pod. After Ctrl+C the current step fails and the Pod is still removed. */
async function withPod<T>(
  open: (tools: Tools) => Promise<Pod>,
  note: Ports['note'],
  use: (pod: Pod) => Promise<T>,
) {
  let interrupted = false
  const signal = () => {
    if (interrupted) process.exit(130)
    interrupted = true
    note(messages.world.interrupting)
  }
  const check = () => {
    if (interrupted) throw Error(messages.world.interrupted)
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const name of signals) process.on(name, signal)
  try {
    const pod = await open({ note, check })
    try {
      return await use(pod)
    } finally {
      await pod.close()
    }
  } finally {
    for (const name of signals) process.off(name, signal)
  }
}

async function saveWorld(api: Api, server: string, pause: (milliseconds: number) => Promise<unknown>) {
  let status = await api.submit(server, 'actions', {}, { type: 'save_world' })
  for (let left = 120; !failed(status.state) && status.state !== 'succeeded'; left--) {
    if (!left) throw Error(messages.world.save('timeout'))
    await pause(1000)
    status = await api.operation(server, status.operation_id)
  }
  const reason = 'reason' in status ? (status.reason ?? '') : ''
  // A world that was saved before always ends this way: a new save exists, requested or automatic.
  if (status.state !== 'succeeded' && reason !== 'save_could_be_automatic')
    throw Error(messages.world.save(reason || status.state))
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
  if (saved) {
    note(messages.world.saving(server))
    await saveWorld(ports.api(), server, pause)
  }
  note(messages.world.copying)
  const result = await withPod(
    (tools) => kube.open(server, false, target.node, tools),
    note,
    (pod) => pod.archive(file),
  )
  if (!result) throw Error(messages.world.noSave(server))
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
  const players = running ? (await ports.api().read(server, 'players')).length : 0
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
  const back = (path: string) =>
    messages.world.back(
      `astroctl restore ${server} --context ${quoted(options.context)} --file ${quoted(path)} --apply`,
    )
  if (!options.apply)
    return {
      data: { ...plan, applied: false, next: messages.world.preview },
      text: [
        messages.world.contains(file, world.server),
        ...lines(world.saves),
        messages.world.loads(active.name, active.date),
        running ? messages.world.planRunning(server) : messages.world.planStopped(server),
        ...(players ? [messages.world.players(String(players))] : []),
        messages.world.preview,
      ].join('\n'),
    }
  if (players) throw Error(messages.world.players(String(players)))

  const previous = backupPath(home, server + '-before-restore', now())
  let state = 'unchanged'
  let kept: string | undefined
  try {
    if (running) {
      note(messages.world.stopping(server))
      await ports.api().submit(server, 'stop', { wait: true })
      for (let left = 90; (await kube.target(server)).state !== 'stopped'; left--) {
        if (!left) throw Error(messages.world.changing(server))
        await pause(2000)
      }
    }
    note(messages.world.copying)
    await withPod(
      (tools) => kube.open(server, true, undefined, tools),
      note,
      async (pod) => {
        await pod.prepare()
        kept = (await pod.archive(previous))?.file
        note(kept ? messages.world.kept(kept) : messages.world.nothingKept)
        const head = await pod.upload(world.saves, active.name)
        // Nothing can lock the server, so look again right before the replacement.
        const latest = await kube.target(server)
        if (latest.state !== 'stopped' || latest.others.length) throw Error(messages.world.started(server))
        note(messages.world.replacing)
        const result = await pod.replace(head)
        state = result.state
        if (state === 'unchanged') throw Error(messages.world.replace(result.reason))
        if (state === 'unknown') throw Error(messages.world.uncertain)
      },
    )
  } catch (error) {
    const text = [(error as Error).message]
    if (state === 'unknown') text.push(...(kept ? [back(kept)] : []))
    else {
      text.push(messages.world.unchanged)
      if (running) {
        const restarted = await ports
          .api()
          .submit(server, 'start', {})
          .then(
            () => true,
            () => false,
          )
        text.push(restarted ? messages.world.restarting(server) : messages.world.stillStopped(server))
      }
    }
    throw Error(text.join(' '))
  }

  if (running) {
    note(messages.world.starting(server))
    try {
      await ports.api().submit(server, 'start', { wait: true, timeout: startLimit })
      for (let left = 30; ; left--) {
        const saves = await ports
          .api()
          .read(server, 'saves')
          .catch(() => undefined)
        if (
          saves?.active_save_name === active.name &&
          saves.game_list.some((save) => save.name === active.name)
        )
          break
        if (!left) throw Error(messages.world.notLoaded(active.name))
        await pause(2000)
      }
    } catch (error) {
      throw Error(
        [(error as Error).message, messages.world.restoredOnly, ...(kept ? [back(kept)] : [])].join(' '),
      )
    }
  }
  return {
    data: { ...plan, applied: true, previous: kept ?? '', next: kept ? back(kept) : '' },
    text: [
      messages.world.restored(server, active.name, active.date),
      ...(running ? [messages.world.checked] : [messages.world.startNext(server)]),
      ...(kept ? [back(kept)] : []),
    ].join('\n'),
  }
}
