import { request } from 'node:https'
import { readFileSync } from 'node:fs'
import type { Command } from 'commander'
import { privateFile } from '../profile.js'

export type Credentials = { host: string; ca?: string; operator: string; viewer: string }
export function addCredentials(cmd: Command) {
  return cmd
    .requiredOption('--host <dns>', 'Ingress DNS name and TLS identity')
    .option('--ca <file>', 'Ingress CA bundle')
    .requiredOption('--operator <file>', 'Operator token file')
    .requiredOption('--viewer <file>', 'Factory viewer token file')
}
export class UnexpectedStatus extends Error {
  constructor(
    path: string,
    readonly status: number,
    expected: number | readonly number[],
  ) {
    super(`${path} returned HTTP ${status}, expected ${expected}`)
  }
}

export class Management {
  readonly operator: string
  readonly viewer: string
  private readonly host: string
  private readonly ca?: Buffer
  private readonly address: string
  private readonly port: number
  constructor(args: Credentials, address: string | undefined, port: number) {
    if (!/^[a-zA-Z0-9.-]+$/.test(args.host) || !Number.isInteger(port) || port < 1 || port > 65535)
      throw Error('Invalid Ingress host or port')
    this.host = args.host
    this.address = address || args.host
    this.port = port
    this.ca = args.ca ? readFileSync(args.ca) : undefined
    this.operator = privateFile(args.operator, 258).trim()
    this.viewer = privateFile(args.viewer, 258).trim()
    if (
      this.operator === this.viewer ||
      ![this.operator, this.viewer].every((t) => /^[a-zA-Z0-9._~+/-]+=*$/.test(t))
    )
      throw Error('Supply separate, nonempty operator and viewer token files')
  }
  async request(
    method: string,
    path: string,
    expected: number | readonly number[],
    token?: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<[any, string | undefined]> {
    if (!/^\/api\/[a-zA-Z0-9_./-]+$/.test(path) || path.includes('..'))
      throw Error('Unexpected management route')
    const h: Record<string, string> = { ...headers, Host: this.host }
    if (token) h.Authorization = 'Bearer ' + token
    const payload = body === undefined ? undefined : JSON.stringify(body)
    if (payload !== undefined) h['Content-Type'] = 'application/json'
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: this.address,
          servername: this.host,
          port: this.port,
          ca: this.ca,
          method,
          path,
          headers: h,
          agent: false,
          rejectUnauthorized: true,
        },
        (res) => {
          const status = res.statusCode ?? 0
          const received: Buffer[] = []
          let count = 0
          res.on('error', reject)
          res.on('data', (chunk: Buffer) => {
            count += chunk.length
            if (count > 524288) res.destroy(Error('Management response too large'))
            else received.push(chunk)
          })
          res.on('end', () => {
            if (!(typeof expected === 'number' ? [expected] : expected).includes(status))
              return reject(new UnexpectedStatus(path, status, expected))
            if (res.headers['cache-control'] !== 'no-store')
              return reject(Error('Response lacks the API cache policy'))
            if (![200, 202].includes(status)) return resolve([undefined, undefined])
            try {
              resolve([JSON.parse(Buffer.concat(received).toString()), res.headers.location])
            } catch {
              reject(Error('Invalid management response'))
            }
          })
        },
      )
      const timer = setTimeout(() => req.destroy(Error('Management request timed out')), 12000)
      req.on('error', reject).on('close', () => clearTimeout(timer))
      req.end(payload)
    })
  }
}
