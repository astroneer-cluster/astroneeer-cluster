import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createServer } from 'node:https'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, login, logout } from '../src/api.js'
import type { Receipt } from '../src/contract.js'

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
let requests: { url: string; method: string; body: string; key?: string; tag?: string; auth?: string }[] = []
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
      tag: req.headers['if-match'],
    })
    const [status, data] = replies.shift() ?? [500, {}]
    if (!status) return res.destroy()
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
it('shows a readable save receipt on stdout even when piped, with JSON available on request', async () => {
  const saved = {
    server_id: 'my-planet',
    operation_id: 'checker-5e02fca0-37fb-4e18-b3b6-1b973a125a5a',
    state: 'queued',
  }
  replies = [[202, saved], [202, saved]]
  const run = (...args: string[]) =>
    promisify(execFile)(process.execPath, ['dist/index.js', '--home', home, 'save', 'my-planet', ...args], {
      env: { ...process.env, ASTROCTL_LANG: 'ko' },
    })
  const result = await run()
  expect(result.stdout).toContain('my-planet')
  expect(result.stdout).toContain('저장')
  expect(result.stdout).toContain('대기')
  expect(result.stdout).toContain('작업 ID')
  expect(result.stdout).toContain('astroctl operation my-planet ' + saved.operation_id + ' --wait')
  expect(result.stdout).not.toMatch(/[{}\x1b]|"operation_id"/)
  expect(result.stderr).toBe('')
  expect(JSON.parse((await run('--json')).stdout)).toEqual(saved)
})

it('reports the initial receipt and each distinct state or stage while waiting', async () => {
  const initial = {
    server_id: 'factory',
    operation_id: op.replace('router', 'api'),
    external_join: 'unknown',
    state: 'pending',
  }
  const reserved = { ...initial, state: 'running', stage: 'reserve_endpoint' }
  const routed = { ...reserved, stage: 'install_route' }
  const done = { ...routed, state: 'succeeded' }
  replies = [
    [202, initial],
    [200, reserved],
    [200, reserved],
    [200, routed],
    [200, done],
  ]
  const updates: Receipt[] = []
  const api = connect(home, (status) => updates.push(status))
  expect(await api.submit('factory', 'create', { wait: true })).toEqual(done)
  expect(updates).toEqual([initial, reserved, routed, done])
  expect(requests.map((r) => r.method)).toEqual(['POST', 'GET', 'GET', 'GET', 'GET'])
}, 10_000)
it('does not report polling updates for a non-waiting request or a single lookup', async () => {
  replies = [
    [202, receipt],
    [200, receipt],
  ]
  const updates: Receipt[] = []
  const api = connect(home, (status) => updates.push(status))
  await api.submit('factory', 'stop', {})
  await api.operation('factory', op)
  expect(updates).toEqual([])
})
it('reports terminal failure before rejecting a wait, including immediate failure', async () => {
  const failure = { ...receipt, state: 'failed', reason: 'timeout' }
  replies = [[202, failure]]
  const updates: Receipt[] = []
  const api = connect(home, (status) => updates.push(status))
  await expect(api.submit('factory', 'stop', { wait: true })).rejects.toThrow(/failed.*timeout/)
  expect(updates).toEqual([failure])
  expect(requests).toHaveLength(1)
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
  const updates: Receipt[] = []
  await expect(connect(home, (status) => updates.push(status)).restart('factory', {})).rejects.toThrow()
  expect(updates).toEqual([receipt])
  expect(requests).toHaveLength(2)
})
it('keeps create without a context on the API path, including JSON and retry keys', async () => {
  replies = [[503, {}]]
  const run = promisify(execFile)
  await expect(
    run(process.execPath, ['dist/index.js', '--home', home, 'create', 'moon', '--key', 'retry', '--json']),
  ).rejects.toMatchObject({ code: 1 })
  expect(requests).toMatchObject([
    { url: '/api/servers', method: 'POST', body: '{"server_id":"moon"}', key: 'retry' },
  ])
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
  const updates: Receipt[] = []
  await expect(connect(home, (status) => updates.push(status)).restart('factory', {})).rejects.toThrow()
  expect(updates).toEqual([receipt])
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

const vectors = JSON.parse(readFileSync('scripts/k3s/fixtures/ip-acl.json', 'utf8'))
const [factory, second] = vectors.worlds
const [alice, network] = factory.entries
const added = { ...second, entries: [network], desired_revision: 2, applied_revision: 2 }
const pending = { ...added, applied_revision: null, status: 'pending' }
const add = ['add', 'second', '198.51.100.11/29', '--expires-at', network.expires_at]
const acl = async (...args: string[]) => {
  try {
    return {
      code: 0,
      ...(await promisify(execFile)(
        process.execPath,
        ['dist/index.js', '--home', home, '--json', 'acl', ...args],
        {
          env: { ...process.env, PATH: '', ASTROCTL_LANG: 'en' },
        },
      )),
    }
  } catch (e) {
    return e as Error & { code: number; stderr: string; stdout: string }
  }
}

it('lists each world over authenticated HTTPS and previews the normalized change without writing', async () => {
  replies = [
    [200, factory],
    [200, second],
  ]
  const list = await acl('list', 'factory')
  expect(list.code).toBe(0)
  expect(JSON.parse(list.stdout)).toMatchObject({ ...factory, applied_mode: 'allowlist' })
  const preview = await acl(...add)
  expect(preview.code).toBe(0)
  expect(JSON.parse(preview.stdout)).toMatchObject({
    ...second,
    preview: true,
    change: { action: 'add', cidr: network.cidr, expires_at: network.expires_at },
    active_entries: 0,
    proposed_active_entries: 1,
  })
  expect(requests).toMatchObject(
    ['factory', 'second'].map((id) => ({
      method: 'GET',
      url: '/api/' + id + '/ip-acl',
      auth: 'Bearer ' + secret,
    })),
  )
})

it.each([0, 503])(
  'retries a lost write (%i) exactly once with the original key and revision, then confirms delivery',
  async (status) => {
    replies = [
      [200, second],
      [status, {}],
      [202, pending],
      [200, added],
    ]
    const result = await acl(...add, '--apply')
    expect(result.code).toBe(0)
    expect(result.stderr).toContain('second')
    expect(result.stderr).not.toContain(secret)
    expect(result.stderr).not.toContain(network.cidr)
    expect(JSON.parse(result.stdout)).toMatchObject({ ...added, applied_mode: 'allowlist', preview: false })
    const [, first, retry] = requests
    expect(requests.map((r) => r.method)).toEqual(['GET', 'POST', 'POST', 'GET'])
    expect(first).toMatchObject({
      url: vectors.mutations[0].path,
      tag: vectors.mutations[0].headers['If-Match'],
      key: expect.any(String),
    })
    expect(JSON.parse(first.body)).toEqual({ cidr: network.cidr, expires_at: network.expires_at })
    expect(retry).toEqual(first)
  },
)
it('reports exactly the unexpired overlapping grants during removal preview', async () => {
  const range = { ...network, cidr: '203.0.113.0/24', expires_at: null }
  const expired = { ...factory.entries[2], cidr: '203.0.113.0/28', expires_at: '2000-01-01T00:00:00Z' }
  replies = [[200, { ...factory, entries: [alice, range, expired] }]]
  const result = await acl('remove', 'factory', alice.entry_id)
  expect(result.code).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({
    overlapping_entries: [range.entry_id],
    proposed_active_entries: 1,
  })
  expect(requests).toHaveLength(1)
})
it('removes by ID and warns before an explicit open mode recovery', async () => {
  const removed = {
    ...factory,
    entries: factory.entries.slice(1),
    desired_revision: 10,
    applied_revision: 10,
  }
  replies = [
    [200, factory],
    [200, removed],
    [200, second],
    [200, { ...second, mode: 'open', desired_revision: 2, applied_revision: 2 }],
  ]
  expect((await acl('remove', 'factory', alice.entry_id, '--apply')).code).toBe(0)
  const open = await acl('mode', 'second', 'open', '--apply')
  expect(open.code).toBe(0)
  expect(open.stderr).toContain('everyone')
  expect(JSON.parse(open.stdout).applied_mode).toBe('open')
  expect(requests[1]).toMatchObject({
    url: vectors.mutations[2].path,
    method: 'DELETE',
    tag: vectors.mutations[2].headers['If-Match'],
    body: '',
  })
  expect(requests[3]).toMatchObject({
    url: '/api/second/ip-acl/mode',
    method: 'PUT',
    body: '{"mode":"open"}',
  })
})
it.each([401, 403, 404, 302])(
  'refuses %i without exposing error data or trying another route',
  async (status) => {
    replies = [[status, { debug: secret }]]
    const result = await acl(...add, '--apply')
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(String(status))
    expect(result.stderr).not.toContain(secret)
    expect(result.stderr).not.toContain(network.cidr)
    expect(requests).toHaveLength(1)
  },
)
it.each([409, 412])('requires a fresh review on HTTP %i without rebasing', async (status) => {
  replies = [
    [200, second],
    [status, {}],
  ]
  const result = await acl(...add, '--apply')
  expect(result.code).toBe(1)
  expect(result.stderr).toMatch(/refresh/i)
  expect(requests).toHaveLength(2)
})
it('refuses unsupported rewritten paths and duplicate networks before mutation', async () => {
  replies = [
    [200, vectors.rewritten.get],
    [200, factory],
  ]
  const result = await acl('mode', 'factory', 'open', '--apply')
  expect(result.code).toBe(1)
  expect(JSON.parse(result.stdout).status).toBe('unsupported')
  expect((await acl('add', 'factory', '198.51.100.9/29', '--apply')).code).toBe(1)
  expect(requests.map((r) => r.method)).toEqual(['GET', 'GET'])
})
it('never confirms a superseded, contradictory or unrelated receipt', async () => {
  for (const invalid of [
    factory,
    { ...added, binding_id: factory.binding_id },
    { ...added, listener_port: 8777 },
    { ...added, desired_revision: 3, applied_revision: 3 },
    { ...added, entries: [] },
    { ...added, applied_revision: null },
    { ...added, mode: 'open' },
  ]) {
    replies = [
      [200, second],
      [202, pending],
      [200, invalid],
    ]
    expect((await acl(...add, '--apply')).code).toBe(1)
  }
}, 15000)
it('returns a nonzero structured pending or failed result without claiming an applied mode', async () => {
  for (const status of ['pending', 'failed']) {
    const unresolved = { ...pending, status }
    replies = [[200, second], [202, unresolved], ...Array(20).fill([200, unresolved])]
    const result = await acl(...add, '--apply', '--timeout', '1')
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ ...unresolved, applied_mode: null })
  }
})
