import { request } from 'node:https'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { messages } from './messages/index.js'

const profile = z.object({ url: z.string(), tokenFile: z.string().min(1), ca: z.string().min(1).optional() })
export type Profile = z.infer<typeof profile>
export function normalize(options: Profile): Profile {
  const parsed = profile.safeParse(options)
  if (!parsed.success) throw Error(messages.profile.settings)
  const { url, tokenFile, ca } = parsed.data
  let origin
  try {
    origin = new URL(url)
  } catch {
    throw Error(messages.profile.https)
  }
  if (
    !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(url) ||
    origin.username ||
    origin.password ||
    origin.protocol !== 'https:'
  )
    throw Error(messages.profile.origin)
  return { url: origin.origin, tokenFile: resolve(tokenFile), ca: ca ? resolve(ca) : undefined }
}
export function privateFile(path: string, max: number) {
  const error = Error(messages.profile.privateFile)
  let fd
  try {
    if (!lstatSync(path).isFile()) throw error
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const st = fstatSync(fd)
    if (!st.isFile() || st.size > max || (process.getuid && (st.uid !== process.getuid() || st.mode & 0o077)))
      throw error
    return readFileSync(fd, 'utf8')
  } catch {
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
const configPath = (home: string) => join(home, 'auth.json')
const stored = profile.extend({ format: z.literal('astroctl/v1') }).strict()
export function current(home: string): Profile {
  try {
    return normalize(stored.parse(JSON.parse(privateFile(configPath(home), 16384))))
  } catch {
    throw Error(messages.profile.missing)
  }
}
export function checkDestination(home: string) {
  if (!lstatSync(configPath(home), { throwIfNoEntry: false })) return
  try {
    current(home)
  } catch {
    throw Error(messages.profile.foreign)
  }
}
export function save(home: string, config: Profile) {
  mkdirSync(home, { mode: 0o700, recursive: true })
  const tmp = join(home, '.auth-' + randomUUID())
  try {
    writeFileSync(tmp, JSON.stringify({ format: 'astroctl/v1', ...config }) + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
    checkDestination(home)
    renameSync(tmp, configPath(home))
  } finally {
    rmSync(tmp, { force: true })
  }
}
export function logout(home: string) {
  checkDestination(home)
  rmSync(configPath(home), { force: true })
}

function httpError(code: number) {
  const reasons: Record<number, string> = {
    401: messages.profile.http401,
    403: messages.profile.http403,
    404: messages.profile.http404,
    409: messages.profile.http409,
    503: messages.profile.http503,
  }
  return Object.assign(Error(`HTTP ${code} · ${reasons[code] ?? messages.profile.http}`), { status: code })
}
export function transport(config: Profile) {
  const request = exchange(config)
  return async function send(path: string, key?: string, body?: unknown, timeout = 10000) {
    return (await request(path, { key, body, timeout })).data
  }
}

type RequestOptions = {
  method?: 'POST' | 'DELETE' | 'PUT'
  ifMatch?: string
  key?: string
  body?: unknown
  timeout?: number
}

export function exchange(config: Profile) {
  const token = privateFile(config.tokenFile, 258).replace(/\r?\n$/, '')
  if (token.length < 32 || token.length > 256 || !/^[a-zA-Z0-9._~+/-]+=*$/.test(token))
    throw Error(messages.profile.token)
  const ca = config.ca ? readFileSync(config.ca) : undefined
  return async function send(
    path: string,
    { method, ifMatch, key, body, timeout = 10000 }: RequestOptions = {},
  ): Promise<{ status: number; data: unknown }> {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const headers: Record<string, string> = { Authorization: 'Bearer ' + token, Accept: 'application/json' }
    if (key) headers['Idempotency-Key'] = key
    if (ifMatch) headers['If-Match'] = ifMatch
    if (payload !== undefined) headers['Content-Type'] = 'application/json'
    const limit = /\/(players|saves)$/.test(path) ? 524288 : 65536
    return new Promise((resolve, reject) => {
      const req = request(
        config.url + path,
        {
          method: method ?? (key ? 'POST' : 'GET'),
          headers,
          ca,
          rejectUnauthorized: true,
          agent: false,
          signal: AbortSignal.timeout(timeout),
        },
        (res) => {
          if (res.statusCode !== 200 && !(key && res.statusCode === 202)) {
            reject(httpError(res.statusCode ?? 0))
            res.destroy()
            return
          }
          let size = 0
          const parts: Buffer[] = []
          res.on('data', (part: Buffer) => {
            size += part.length
            if (size > limit) {
              reject(Error(messages.profile.size))
              res.destroy()
              return
            }
            parts.push(part)
          })
          res.on('error', () =>
            reject(Object.assign(Error(messages.profile.interrupted), { transient: true })),
          )
          res.on('end', () => {
            try {
              const data = JSON.parse(Buffer.concat(parts).toString('utf8'))
              if (JSON.stringify(data).includes(token)) throw Error()
              resolve({ status: res.statusCode!, data })
            } catch {
              reject(Error(messages.profile.json))
            }
          })
        },
      )
      req.on('error', () => reject(Object.assign(Error(messages.profile.connection), { transient: true })))
      req.end(payload)
    })
  }
}
