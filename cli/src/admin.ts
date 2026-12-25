import { setTimeout as delay } from 'node:timers/promises'
import { serverId } from './contract.js'
import { context } from './deploy.js'
import { messages } from './messages/index.js'
import { playerId, steamId } from './steam.js'
import { check, cluster, kubectl } from './world-pod.js'
import { guard, guests, lifecycle, usable, withPod, type Ports } from './world-server.js'

export type AdminOptions = { context: string; remove?: boolean; apply?: boolean }
/**
 * Makes a Steam account an admin. The console of a running game cannot set the category of an ID, so the entry goes
 * into the settings while the server is stopped.
 */
export async function setAdmin(
  server: string,
  profile: string,
  options: AdminOptions,
  ports: Ports & { get?: typeof fetch },
) {
  const { note, run = kubectl, pause = delay } = ports
  const text = messages.admin
  serverId(server)
  const kube = cluster(context(options.context), run)
  const steam = await steamId(profile, ports.get)
  const url = 'https://steamcommunity.com/profiles/' + steam
  const target = await kube.target(server)
  const running = usable(target, server)
  if (target.others.length) throw Error(messages.world.mounted(target.others.join(', ')))
  const { players, problem } = running
    ? await guests(ports.api, server, text.players)
    : { players: 0, problem: '' }
  const plan = {
    mode: options.remove ? 'remove-admin' : 'admin',
    server,
    context: options.context,
    steam_id: steam,
    player_id: playerId(steam),
    running,
    players,
  }
  if (!options.apply)
    return {
      data: { ...plan, applied: false, next: text.preview },
      text: [
        options.remove ? text.planRemove(server, url) : text.planAdd(server, url),
        running ? text.planRunning(server) : text.planStopped(server),
        ...(problem ? [problem] : []),
        text.preview,
      ].join('\n'),
    }
  if (problem) throw Error(problem)

  const life = guard(options.context, note)
  const game = lifecycle(kube, ports.api, server, options, life, pause)
  let state = 'unchanged'
  const settings = () => {
    if (state === 'same') return text.already
    if (state === 'changed') return text.changed
    return state === 'unknown' ? text.uncertain : text.unchanged
  }
  const fail = (...parts: string[]) => Error(parts.filter(Boolean).join(' '))
  try {
    try {
      if (running) {
        note(messages.world.stopping(server))
        await game.stop()
      }
      await withPod(kube.open(server, true, undefined, life), async (pod) => {
        // A running game would write its own list over the change.
        const stopped = async (problem: string) => {
          if ((await kube.target(server, life.signal)).state !== 'stopped') throw Error(problem)
        }
        await stopped(messages.world.started(server))
        check(life.signal)
        note(text.writing)
        state = 'unknown'
        const result = await pod.category(plan.player_id, options.remove ? 'Unlisted' : 'Admin')
        state = result.state
        if (state === 'owner' && options.remove) throw Error(text.owner(server))
        if (result.reason === 'connection') throw Error(messages.world.transfer(result.reason))
        if (state === 'unchanged' || state === 'unknown') throw Error(text.failed(result.reason))
        await stopped(text.late(server))
      })
    } catch (error) {
      throw fail((error as Error).message, settings(), await game.startAgain())
    }
    if (running) {
      note(messages.world.starting(server))
      try {
        await game.start()
      } catch (error) {
        throw fail((error as Error).message, settings(), await game.standing())
      }
    }
    const done = options.remove ? text.removed : text.added
    return {
      data: { ...plan, applied: true },
      text: [
        state === 'owner' ? text.owner(server) : done(server, url),
        running ? messages.world.isRunning(server) : messages.world.startNext(server),
      ].join('\n'),
    }
  } finally {
    life.end()
  }
}
