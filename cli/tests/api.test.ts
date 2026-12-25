import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createServer } from 'node:https'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, login, logout } from '../src/api.js'

const home = mkdtempSync(join(tmpdir(), 'astroctl test '))
const tokenFile = join(home, 'token')
const ca = join(home, 'test.crt')
const key = join(home, 'test.key')
const secret = 'X'.repeat(64)
const profile = join(home, 'auth.json')
const grants = { actor: 'eve', servers: { factory: 'operate' }, cluster_permissions: [] }
const op = 'router-12345678-abcd-1234-9876-123456789abc'
const receipt = { server_id: 'factory', operation_id: op, action: 'stop', state: 'queued', reason: null }
let url = ''
let replies: [number, unknown][] = []
let requests: { url: string; method: string; body: string; key?: string; auth?: string }[] = []
let server: ReturnType<typeof createServer>
beforeAll(async () => {
  execFileSync(
    'openssl',
    [
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-x509',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      ca,
    ],
    { stdio: 'ignore' },
  )
  server = createServer({ cert: readFileSync(ca), key: readFileSync(key) }, async (req, res) => {
    let body = ''
    for await (const data of req) body += data
    requests.push({
      url: req.url!,
      method: req.method!,
      body,
      key: req.headers['idempotency-key'] as string,
      auth: req.headers.authorization,
    })
    const [status, data] = replies.shift() ?? [500, {}]
    res.writeHead(status, { 'content-type': 'application/json', location: url + '/do-not-follow' })
    res.end(JSON.stringify(data))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('fixture')
  url = 'https://127.0.0.1:' + address.port
})
beforeEach(async () => {
  writeFileSync(tokenFile, secret + '\r\n', { mode: 0o600 })
  replies = [[200, grants]]
  await login(home, { url, tokenFile, ca })
  requests = []
})
afterAll(() => {
  server?.close()
  rmSync(home, { recursive: true, force: true })
})

it('re-reads the rotated token, stores paths only and logout keeps the source', async () => {
  expect(readFileSync(profile, 'utf8')).not.toContain(secret)
  writeFileSync(tokenFile, 'a'.repeat(32))
  replies = [[200, { ...grants, unrelated: 'private' }]]
  expect(await connect(home).me()).toEqual(grants)
  expect(requests).toMatchObject([{ url: '/api/me', method: 'GET', auth: 'Bearer ' + 'a'.repeat(32) }])
  logout(home)
  expect(existsSync(profile)).toBe(false)
  expect(existsSync(tokenFile)).toBe(true)
})
it.each([401, 403, 404, 409, 503, 302])(
  'rejects %i without replay, error body or profile replacement',
  async (code) => {
    const original = readFileSync(profile, 'utf8')
    replies = [[code, { debug: secret }]]
    const error = await login(home, { url, tokenFile, ca }).catch((e) => e)
    expect(error.message).toContain(String(code))
    expect(error).not.toHaveProperty('code')
    expect(error.message).not.toContain(secret)
    expect(requests).toHaveLength(1)
    expect(readFileSync(profile, 'utf8')).toBe(original)
  },
)
it('rejects plaintext, credentials in URLs, untrusted TLS and invalid credentials', async () => {
  for (const bad of ['http://bad', url + '/api', url + '?bad', url.replace('//', '//a:b@')])
    await expect(login(home, { url: bad, tokenFile, ca })).rejects.toThrow()
  await expect(login(home, { url, tokenFile })).rejects.toThrow()
  writeFileSync(tokenFile, 'invalid\ninjection')
  await expect(login(home, { url, tokenFile, ca })).rejects.toThrow()
  expect(requests).toEqual([])
})
it('validates actor and grants and rejects mismatched server replies and oversized responses', async () => {
  replies = [
    [200, { ...grants, servers: { other: 'admin' } }],
    [200, { server_id: 'peer' }],
    [200, { text: 'x'.repeat(67000) }],
  ]
  const api = connect(home)
  await expect(api.me()).rejects.toThrow()
  await expect(api.read('factory', 'status')).rejects.toThrow()
  await expect(api.read('factory', 'status')).rejects.toThrow()
})
it('enforces server, operation and idempotency key boundaries before requests', async () => {
  const api = connect(home)
  for (const bad of ['../peer', 'servers', 'x-', 'a'.repeat(41), 'Upper'])
    await expect(api.read(bad, 'players')).rejects.toThrow()
  await expect(api.operation('factory', 'bad/x')).rejects.toThrow()
  await expect(api.submit('factory', 'start', { key: 'bad key' })).rejects.toThrow()
  expect(requests).toEqual([])
})
it('keeps the status of a refused request, so that a caller can tell it from a lost answer', async () => {
  replies = [[409, {}]]
  const error = await connect(home)
    .submit('factory', 'start', {})
    .catch((e) => e)
  expect(error.message).toMatch(/^HTTP 409 .*retry key/)
  expect(error.cause).toMatchObject({ status: 409 })
  // The command line hides the text of errors that have a code, because they come from the system.
  expect(error.cause).not.toHaveProperty('code')
})
it('polls a single stop operation and starts only after confirmed success', async () => {
  replies = [
    [202, receipt],
    [200, { ...receipt, state: 'succeeded' }],
    [202, { ...receipt, action: 'start' }],
  ]
  await connect(home).restart('factory', { key: 'my-restart' })
  expect(requests.map((r) => [r.url, r.method, r.body, r.key])).toEqual([
    ['/api/factory/stop', 'POST', '', 'my-restart-stop'],
    ['/api/factory/operations/' + op, 'GET', '', undefined],
    ['/api/factory/start', 'POST', '', 'my-restart-start'],
  ])
})
it.each(['failed', 'interrupted'])('never starts after a stop that %s', async (state) => {
  replies = [
    [202, receipt],
    [200, { ...receipt, state }],
  ]
  await expect(connect(home).restart('factory', {})).rejects.toThrow()
  expect(requests).toHaveLength(2)
})
it('rejects substituted references and wrong action before proceeding', async () => {
  replies = [
    [202, receipt],
    [200, { ...receipt, operation_id: op.replace('abc', 'def'), state: 'succeeded' }],
  ]
  await expect(connect(home).restart('factory', {})).rejects.toThrow()
  expect(requests).toHaveLength(2)
})
it('submits exact typed action and provisioning bodies without retrying ambiguous errors', async () => {
  replies = [
    [202, { ...receipt, operation_id: op.replace('router', 'checker') }],
    [503, {}],
  ]
  const api = connect(home)
  await api.submit('factory', 'actions', { key: 'k' }, { type: 'save_world' })
  await expect(api.submit('factory', 'create', { key: 'again' })).rejects.toThrow(/503.*again/)
  expect(requests).toMatchObject([
    { url: '/api/factory/actions', body: '{"type":"save_world"}', key: 'k' },
    { url: '/api/servers', body: '{"server_id":"factory"}', key: 'again' },
  ])
})
it('preserves an unrelated file or a token at the profile path', async () => {
  const other = mkdtempSync(join(tmpdir(), 'other-'))
  const file = join(other, 'auth.json')
  try {
    writeFileSync(file, secret, { mode: 0o600 })
    replies = [[200, grants]]
    await expect(login(other, { url, tokenFile: file, ca })).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toEqual(secret)
    expect(() => logout(other)).toThrow()
    expect(readFileSync(file, 'utf8')).toEqual(secret)
    expect(requests).toEqual([])
  } finally {
    rmSync(other, { recursive: true, force: true })
  }
})
it('rejects a wrong action returned with an otherwise valid operation reference', async () => {
  replies = [
    [202, receipt],
    [200, { ...receipt, action: 'start', state: 'succeeded' }],
  ]
  await expect(connect(home).restart('factory', {})).rejects.toThrow()
  expect(requests).toHaveLength(2)
})
it.each([undefined, 'job-1'])(
  'keeps the base restart key usable after an ambiguous start response (%s)',
  async (key) => {
    replies = [
      [200, { ...receipt, state: 'succeeded' }],
      [503, {}],
    ]
    const error = await connect(home)
      .restart('factory', { key })
      .catch((e) => e)
    const base = key ?? requests[0].key!.slice(0, -5)
    expect(error.message).toContain('restart factory --key ' + base)
    expect(error.message).not.toContain(base + '-start')
  },
)
it('read output only includes public response fields', async () => {
  const api = connect(home)
  const status = {
    server_id: 'factory',
    local: { state: 'ready', checked_at: null, udp_bound: true, rcon_responded: true, reason: null },
    external: { state: 'unknown', checked_at: null },
    server_name: null,
    build: null,
    access: null,
    world: null,
    average_fps: null,
    fps_history: {
      window_seconds: 3600,
      sample_count: 1,
      min_fps: 28,
      average_fps: 28,
      recent: [{ timestamp: '2026-12-25T10:00:00Z', fps: 28, online_players: 2 }],
    },
    last_saved_at: null,
  }
  replies = [
    [200, { ...status, debug: 'sensitive' }],
    [200, [{ id: 'abc', name: 'Pilot', category: null, debug: 'sensitive' }]],
    [200, { active_save_name: null, game_list: [], internal: 'hidden' }],
  ]
  expect(await api.read('factory', 'status')).toEqual(status)
  expect(await api.read('factory', 'players')).toEqual([{ id: 'abc', name: 'Pilot', category: null }])
  expect(await api.read('factory', 'saves')).toEqual({ active_save_name: null, game_list: [] })
})
