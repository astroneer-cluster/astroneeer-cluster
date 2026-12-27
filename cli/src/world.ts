import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { serverId } from './contract.js'
import { context } from './deploy.js'
import { messages } from './messages/index.js'
import { activeSave, pickWorld, readWorlds, sameSettings, type Save } from './world-archive.js'
import { check, cluster, kubectl } from './world-pod.js'
import {
  ended,
  guard,
  guests,
  lifecycle,
  quoted,
  usable,
  withPod,
  type Pod,
  type Ports,
} from './world-server.js'

export function backupPath(home: string, name: string, now: Date) {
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

export type RestoreOptions = {
  context: string
  file: string
  from?: string
  withSettings?: boolean
  apply?: boolean
}
export async function restoreWorld(home: string, server: string, options: RestoreOptions, ports: Ports) {
  const { note, run = kubectl, now = () => new Date(), pause = delay } = ports
  serverId(server)
  const file = resolve(options.file)
  const kube = cluster(context(options.context), run)
  const world = pickWorld(await readWorlds(file, options.from ?? server), server, options.from)
  const active = activeSave(world)
  const settings = options.withSettings ? world.settings : undefined
  if (options.withSettings && !settings?.length) throw Error(messages.world.noSettings(world.server))
  const target = await kube.target(server)
  const running = usable(target, server)
  if (target.others.length) throw Error(messages.world.mounted(target.others.join(', ')))
  const { players, problem: online } = running
    ? await guests(ports.api, server, messages.world.players)
    : { players: 0, problem: '' }
  const plan = {
    mode: 'restore',
    server,
    context: options.context,
    file,
    source: world.folder,
    saves: list(world.saves),
    active: active.name,
    withSettings: Boolean(settings),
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
        ...(settings ? [messages.world.withSettings] : []),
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
        const sameSaves = same(previous.saves, world.saves)
        if (sameSaves) note(messages.world.already)
        const old = previous.settings
        const replaced = settings && old?.length && !sameSettings(old, settings)
        if (previous.saves.length && (replaced || !sameSaves))
          back = messages.world.back(
            `astroctl restore ${server} --context ${quoted(options.context)} --file ${quoted(kept)}${replaced ? ' --with-settings' : ''} --apply`,
          )
        await pod.stage(await pod.upload(world.saves, active.name, settings))
        // Nothing can lock the server, so look again right before and after the replacement.
        const latest = await kube.target(server, life.signal)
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
