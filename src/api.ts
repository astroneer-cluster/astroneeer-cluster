import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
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
export { logout } from './profile.js'
export async function login(home: string, options: Profile) {
  checkDestination(home)
  const config = normalize(options)
  const result = await new Management(config).me()
  save(home, config)
  return result
}
export function connect(home: string) {
  return new Management(current(home))
}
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
    throw Error('서버, 명령 또는 작업 ID 불일치')
  return result
}

class Management {
  private readonly send
  constructor(config: Profile) {
    this.send = transport(config)
  }
  async me() {
    return checked(identity, await this.send('/api/me'))
  }
  async read(server: string, what: keyof typeof reads) {
    const raw = await this.send('/api/' + serverId(server) + '/' + what)
    if (what === 'players') return checked(reads.players, raw)
    if (what === 'saves') return checked(reads.saves, raw)
    const result = checked(reads.status, raw)
    if (result.server_id !== server) throw Error('다른 서버의 응답입니다.')
    return result
  }
  async operation(server: string, ref: string, timeout = 10000) {
    if (!operationId.safeParse(ref).success) throw Error('잘못된 작업 ID')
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
    for (;;) {
      if (failed(status.state))
        throw Error(
          `${id} · ${status.state} · ${'reason' in status ? (status.reason ?? '') : 'error' in status ? (status.error?.code ?? '') : ''}`,
        )
      if (status.state === 'succeeded') return status
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw Error(`대기 시간 초과. astroctl operation ${server} ${id}`)
      status = await this.operation(server, id, Math.min(remaining, 10000))
      if (
        'action' in receipt &&
        receipt.action &&
        (!('action' in status) || status.action !== receipt.action)
      )
        throw Error('작업 내용 불일치')
      if (!failed(status.state) && status.state !== 'succeeded')
        await delay(Math.min(1500, Math.max(0, deadline - Date.now())))
    }
  }
  async submit(server: string, what: Write, opts: Options, body?: unknown, retryHint?: string) {
    const id = serverId(server)
    const key = opts.key ?? randomUUID()
    if (!/^[!-~]{1,128}$/.test(key)) throw Error('잘못된 Idempotency-Key')
    if (what === 'actions' && !action.safeParse(body).success)
      throw Error('게임 명령의 이름, ID, 분류 또는 모드를 확인하세요.')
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
      throw Error(`${(e as Error).message} · ${retryHint ?? '재시도 키 ' + key}`)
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
    if (!/^[a-zA-Z0-9._-]{1,122}$/.test(key))
      throw Error('restart 키는 영문, 숫자, 점, 밑줄, 하이픈으로 1~122자를 사용하세요.')
    const hint = `같은 요청을 재시도하려면 astroctl restart ${serverId(server)} --key ${key}`
    await this.submit(server, 'stop', { ...opts, key: key + '-stop', wait: true }, undefined, hint)
    return this.submit(server, 'start', { ...opts, key: key + '-start' }, undefined, hint)
  }
}
