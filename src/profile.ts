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

const profile = z.object({ url: z.string(), tokenFile: z.string().min(1), ca: z.string().min(1).optional() })
export type Profile = z.infer<typeof profile>
export function normalize(options: Profile): Profile {
  const parsed = profile.safeParse(options)
  if (!parsed.success) throw Error('인증 설정을 확인하세요.')
  const { url, tokenFile, ca } = parsed.data
  let origin
  try {
    origin = new URL(url)
  } catch {
    throw Error('HTTPS 주소가 필요합니다.')
  }
  if (
    !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(url) ||
    origin.username ||
    origin.password ||
    origin.protocol !== 'https:'
  )
    throw Error('경로나 사용자 정보가 없는 HTTPS 주소를 지정하세요.')
  return { url: origin.origin, tokenFile: resolve(tokenFile), ca: ca ? resolve(ca) : undefined }
}
export function privateFile(path: string, max: number) {
  const error = Error('현재 사용자만 읽는 일반 파일의 경로, 권한 및 크기를 확인하세요.')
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
    throw Error('인증 설정이 없거나 올바르지 않습니다. astroctl auth login을 실행하세요.')
  }
}
export function checkDestination(home: string) {
  if (!lstatSync(configPath(home), { throwIfNoEntry: false })) return
  try {
    current(home)
  } catch {
    throw Error('기존 auth.json이 astroctl 프로필이 아닙니다. 다른 --home을 사용하세요.')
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
  const messages: Record<number, string> = {
    401: '인증 실패. 토큰을 확인하세요.',
    403: '요청 권한이 없습니다.',
    404: '대상 또는 경로가 없습니다. 로그인 시 API의 /api/me 지원을 확인하세요.',
    409: '요청이 충돌했거나 서버 준비가 끝나지 않았습니다.',
    503: '서비스가 일시적으로 응답하지 않습니다.',
  }
  return Error(`HTTP ${code} · ${messages[code] ?? '요청이 거부되었습니다.'}`)
}
export function transport(config: Profile) {
  const token = privateFile(config.tokenFile, 258).replace(/\r?\n$/, '')
  if (token.length < 32 || token.length > 256 || !/^[a-zA-Z0-9._~+/-]+=*$/.test(token))
    throw Error('Bearer 토큰 파일 형식이 올바르지 않습니다.')
  const ca = config.ca ? readFileSync(config.ca) : undefined
  return async function send(path: string, key?: string, body?: unknown, timeout = 10000): Promise<unknown> {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const headers: Record<string, string> = { Authorization: 'Bearer ' + token, Accept: 'application/json' }
    if (key) headers['Idempotency-Key'] = key
    if (payload !== undefined) headers['Content-Type'] = 'application/json'
    const limit = /\/(players|saves)$/.test(path) ? 524288 : 65536
    return new Promise((resolve, reject) => {
      const req = request(
        config.url + path,
        {
          method: key ? 'POST' : 'GET',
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
              reject(Error('API 응답 크기 제한 초과'))
              res.destroy()
              return
            }
            parts.push(part)
          })
          res.on('error', () => reject(Error('API 응답 전송 중단')))
          res.on('end', () => {
            try {
              const data = JSON.parse(Buffer.concat(parts).toString('utf8'))
              if (JSON.stringify(data).includes(token)) throw Error()
              resolve(data)
            } catch {
              reject(Error('안전한 JSON 응답을 받지 못했습니다.'))
            }
          })
        },
      )
      req.on('error', () => reject(Error('HTTPS 연결 실패. 인증서, 주소 및 제한 시간을 확인하세요.')))
      req.end(payload)
    })
  }
}
