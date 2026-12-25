import { randomUUID } from 'node:crypto'
import type { connect } from './api.js'
import { failed, type Receipt } from './contract.js'
import { messages } from './messages/index.js'
import { check, type cluster, type Kubectl, type Target, type Tools } from './world-pod.js'

type Api = Pick<ReturnType<typeof connect>, 'read' | 'submit' | 'operation'>
export type Ports = {
  api: () => Api
  note: (text: string) => void
  run?: Kubectl
  now?: () => Date
  pause?: Pause
}
export type Pause = (milliseconds: number) => Promise<unknown>
export type Pod = Awaited<ReturnType<ReturnType<typeof cluster>['open']>>

// The first start on a slow computer prepares the game for many minutes.
const startLimit = 1500

/** Quotes a value for the shell when it needs that. */
export const quoted = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"

export function usable(target: Target, server: string) {
  if (target.state === 'changing') throw Error(messages.world.changing(server))
  return target.state === 'running'
}

/** Counts the players of a running server. The problem is a text when the server must not stop now. */
export async function guests(api: Ports['api'], server: string, online: (count: string) => string) {
  try {
    const players = (await api().read(server, 'players')).length
    return { players, problem: players ? online(String(players)) : '' }
  } catch (error) {
    return { players: null, problem: messages.world.playersUnknown((error as Error).message, server) }
  }
}

type Guard = Tools & { end: () => void }
/**
 * After the first signal the running step fails, and the command cleans up. A second Ctrl+C leaves at once. A terminal
 * that closes can send several SIGHUP, so they do not count.
 */
export function guard(context: string, note: Ports['note']): Guard {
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

export async function withPod<T>(opened: Promise<Pod>, use: (pod: Pod) => Promise<T>) {
  const pod = await opened
  try {
    return await use(pod)
  } finally {
    await pod.close()
  }
}

/** Waits until the operation has ended. A lookup may fail for a while, because the API can restart. */
export async function ended(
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
export function lifecycle(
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
      for (let left = 30; (await kube.target(server, signal)).state !== 'stopped'; left--) {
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
