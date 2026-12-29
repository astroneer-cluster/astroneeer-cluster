import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { z } from 'zod'
import { current, normalize, save, transport, checkDestination, type Profile } from './profile.js'
import {
  action,
  checked,
  failed,
  identity,
  operation,
  operationId,
  reads,
  serverId,
  type Receipt,
} from './contract.js'
import { messages } from './messages/index.js'
export { logout } from './profile.js'
export async function login(home: string, options: Profile) {
  checkDestination(home)
  const config = normalize(options)
  const result = await new Management(config).me()
  save(home, config)
  return result
}
export function connect(home: string, onUpdate?: (receipt: Receipt) => void) {
  return new Management(current(home), onUpdate)
}
const answers: { [K in keyof typeof reads]: z.ZodType<z.infer<(typeof reads)[K]>> } = reads
type Write = 'start' | 'stop' | 'create' | 'actions'
export type Options = { key?: string; wait?: boolean; timeout?: number }
function checkReceipt(value: unknown, server: string, ref?: string, expected?: Write) {
  const result = checked(operation, value)
  const prefix = expected === 'actions' ? 'checker-' : expected === 'create' ? 'api-' : 'router-'
  if (
    result.server_id !== server ||
    (ref && result.operation_id !== ref) ||
    (expected && !result.operation_id.startsWith(prefix)) ||
    ((expected === 'start' || expected === 'stop') && (!('action' in result) || result.action !== expected))
  )
    throw Error(messages.api.mismatch)
  return result
}

class Management {
  private readonly send
  constructor(
    config: Profile,
    private readonly onUpdate?: (receipt: Receipt) => void,
  ) {
    this.send = transport(config)
  }
  async me() {
    return checked(identity, await this.send('/api/me'))
  }
  async read<K extends keyof typeof reads>(server: string, what: K) {
    const raw = await this.send('/api/' + serverId(server) + '/' + what)
    const result = checked(answers[what], raw)
    if ('server_id' in result && result.server_id !== server) throw Error(messages.api.otherServer)
    return result
  }
  async operation(server: string, ref: string, timeout = 10000) {
    if (!operationId.safeParse(ref).success) throw Error(messages.api.operationId)
    return checkReceipt(
      await this.send(`/api/${serverId(server)}/operations/${ref}`, undefined, undefined, timeout),
      server,
      ref,
    )
  }
  async follow(server: string, receipt: Receipt, timeout = 600) {
    const deadline = Date.now() + timeout * 1000
    const { operation_id: id } = receipt
    let status = receipt
    let previousState: Receipt['state'] | undefined
    let previousStage: string | undefined
    for (;;) {
      // Only report accepted results. Repeated polls can change timestamps without advancing the operation.
      const stage = 'stage' in status ? status.stage : undefined
      if (status.state !== previousState || stage !== previousStage) {
        previousState = status.state
        previousStage = stage
        this.onUpdate?.(structuredClone(status))
      }
      if (failed(status.state))
        throw Error(
          `${id} · ${status.state} · ${'reason' in status ? (status.reason ?? '') : 'error' in status ? (status.error?.code ?? '') : ''}`,
        )
      if (status.state === 'succeeded') return status
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw Error(messages.api.timeout(server, id))
      status = await this.operation(server, id, Math.min(remaining, 10000))
      if (
        'action' in receipt &&
        receipt.action &&
        (!('action' in status) || status.action !== receipt.action)
      )
        throw Error(messages.api.changed)
      if (!failed(status.state) && status.state !== 'succeeded')
        await delay(Math.min(1500, Math.max(0, deadline - Date.now())))
    }
  }
  async submit(server: string, what: Write, opts: Options, body?: unknown, retryHint?: string) {
    const id = serverId(server)
    const key = opts.key ?? randomUUID()
    if (!/^[!-~]{1,128}$/.test(key)) throw Error(messages.api.key)
    if (what === 'actions' && !action.safeParse(body).success) throw Error(messages.api.action)
    const path = what === 'create' ? '/api/servers' : `/api/${id}/${what}`
    let receipt: Receipt
    try {
      receipt = checkReceipt(
        await this.send(path, key, what === 'create' ? { server_id: id } : body),
        id,
        undefined,
        what,
      )
    } catch (e) {
      throw Error(`${(e as Error).message} · ${retryHint ?? messages.api.retryKey(key)}`, { cause: e })
    }
    if (!opts.wait) return receipt
    try {
      return await this.follow(id, receipt, opts.timeout)
    } catch (e) {
      throw Error(`${(e as Error).message} · astroctl operation ${id} ${receipt.operation_id}`)
    }
  }
  async restart(server: string, opts: Options) {
    const key = opts.key ?? randomUUID()
    if (!/^[a-zA-Z0-9._-]{1,122}$/.test(key)) throw Error(messages.api.restartKey)
    const hint = messages.api.restartHint(serverId(server), key)
    await this.submit(server, 'stop', { ...opts, key: key + '-stop', wait: true }, undefined, hint)
    return this.submit(server, 'start', { ...opts, key: key + '-start' }, undefined, hint)
  }
}
