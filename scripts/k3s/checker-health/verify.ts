// Run against release binaries inside the loopback-only checker-health test image.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const host = 'factory-checker.astro-servers.svc'
const uid = 'be86c43a-1467-4923-a711-69f31c6cfd80'

export function certificates(dir: string) {
  const openssl = (...args: string[]) =>
    execFileSync('openssl', args, { cwd: dir, timeout: 10000, stdio: 'pipe' })
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes']
  for (const name of ['server-ca', 'client-ca']) {
    openssl(
      'req',
      '-x509',
      ...key,
      '-days',
      '1',
      '-subj',
      '/CN=' + name,
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-keyout',
      name + '.key',
      '-out',
      name + '.crt',
    )
  }
  for (const [name, ca, usage] of [
    ['checker', 'server-ca', 'serverAuth\nsubjectAltName=DNS:' + host],
    ['router', 'client-ca', 'clientAuth'],
    ['other', 'server-ca', 'clientAuth'],
  ]) {
    openssl('req', ...key, '-subj', '/CN=' + name, '-keyout', name + '.key', '-out', name + '.csr')
    writeFileSync(join(dir, 'extensions'), 'basicConstraints=CA:FALSE\nextendedKeyUsage=' + usage + '\n')
    openssl(
      'x509',
      '-req',
      '-in',
      name + '.csr',
      '-CA',
      ca + '.crt',
      '-CAkey',
      ca + '.key',
      '-CAcreateserial',
      '-days',
      '1',
      '-extfile',
      'extensions',
      '-out',
      name + '.crt',
    )
  }
}
function rcon(socket: Socket, password: string) {
  const replies = new Map<string, unknown>([
    ['DSServerStatistics', { build: 'mock', serverName: 'Factory', saveGameName: 'Moon' }],
    ['DSListPlayers', { playerInfo: [] }],
    ['DSListGames', { activeSaveName: 'Moon', gameList: [] }],
  ])
  let authenticated = false,
    buffer = ''
  socket.on('error', () => socket.destroy())
  socket.setEncoding('utf8')
  socket.on('data', (chunk) => {
    buffer += chunk
    while (buffer.includes('\n')) {
      const at = buffer.indexOf('\n')
      const command = buffer.slice(0, at).trim()
      buffer = buffer.slice(at + 1)
      if (!authenticated) {
        if (command !== password) return socket.end()
        authenticated = true
        continue
      }
      // Leave DSSetDenyUnlisted true unconfirmed while the next probe runs.
      if (!replies.has(command)) return socket.end()
      socket.write(JSON.stringify(replies.get(command)))
    }
  })
}
type Response = { status: number | undefined; headers: http.IncomingHttpHeaders; body: string }
function request(options: https.RequestOptions, body?: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const transport = options.socketPath ? http : https
    const req = transport.request({ ...options, agent: false }, (res) => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        data += chunk
      })
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }))
    })
    req.setTimeout(3000, () => req.destroy(Error('Checker request timed out')))
    req.on('error', reject)
    req.end(body)
  })
}
async function exercise(work: string) {
  certificates(work)
  const password = randomBytes(32).toString('hex')
  writeFileSync(join(work, 'Engine.ini'), '[URL]\nPort=8777\n')
  writeFileSync(
    join(work, 'AstroServerSettings.ini'),
    '[/Script/Astro.AstroServerSettings]\nConsolePassword=' + password + '\n',
    { mode: 0o600 },
  )
  const socketPath = join(work, 'checker.sock')
  const checker = spawn('astro-checker', ['serve'], {
    cwd: work,
    stdio: 'inherit',
    env: {
      ...process.env,
      CHECKER_SERVER_ID: 'factory',
      CHECKER_POD_UID: uid,
      CHECKER_POLL_SECS: '1',
      CHECKER_CONFIG_DIR: work,
      CHECKER_SOCKET: socketPath,
      CHECKER_STATE_DIR: work,
      CHECKER_HEALTH_LISTEN: '127.0.0.1:8443',
      CHECKER_HEALTH_TLS_CERT_FILE: 'checker.crt',
      CHECKER_HEALTH_TLS_KEY_FILE: 'checker.key',
      CHECKER_HEALTH_CLIENT_CA_FILE: 'client-ca.crt',
    },
  })
  const file = (name: string) => readFileSync(join(work, name))
  const tls = (method = 'GET', path = '/status', identity: string | null = 'router') =>
    request({
      method,
      path,
      hostname: host,
      port: 8443,
      ca: file('server-ca.crt'),
      ...(identity ? { cert: file(identity + '.crt'), key: file(identity + '.key') } : {}),
    })
  const unix = (method: string, path: string, body?: string) =>
    request(
      {
        method,
        path,
        socketPath,
        headers: body ? { 'content-type': 'application/json', 'idempotency-key': 'slow-operation' } : {},
      },
      body,
    )
  const status = async () => {
    const response = await tls()
    assert.equal(response.status, 200)
    assert.equal(response.headers['cache-control'], 'no-store')
    return JSON.parse(response.body)
  }
  async function waitFor(description: string, predicate: (sample: any) => boolean | Promise<boolean>) {
    const deadline = performance.now() + 6000
    while (performance.now() < deadline) {
      assert.equal(checker.exitCode, null, 'Checker exited')
      try {
        const sample = await status()
        if (await predicate(sample)) return sample
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error
      }
      await delay(50)
    }
    throw Error('Timed out waiting for ' + description)
  }
  function router(start: string, expected = 'not ready', pod = uid, ca = 'server-ca.crt') {
    const result = spawnSync('astro-router', ['check-readiness', 'factory', pod, start], {
      cwd: work,
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...process.env,
        ROUTER_CHECKER_SERVER_CA_FILE: ca,
        ROUTER_CHECKER_CLIENT_CERT_FILE: 'router.crt',
        ROUTER_CHECKER_CLIENT_KEY_FILE: 'router.key',
      },
    })
    assert.equal(result.status, expected === 'ready' ? 0 : 1, result.stderr)
    assert.equal(result.stdout.trim(), expected, result.stderr)
    if (!expected) assert.match(result.stderr, /checker request failed/)
  }
  const udp = createSocket('udp4'),
    server = createServer((socket) => rcon(socket, password))
  let bound = false
  try {
    await once(checker, 'spawn')
    const start = new Date().toISOString()
    await waitFor('startup', (sample) => sample.local.state === 'starting')
    router(start)
    for (const identity of [null, 'other']) {
      await assert.rejects(tls('GET', '/status', identity), (error: NodeJS.ErrnoException) =>
        /^(ECONNRESET|ERR_SSL_)/.test(error.code ?? ''),
      )
    }
    assert.equal((await tls('POST', '/actions')).status, 404)
    assert.equal((await tls('GET', '/players')).status, 404)
    assert.equal((await tls('HEAD', '/status')).status, 405)

    udp.bind(8777, '127.0.0.1')
    await once(udp, 'listening')
    bound = true
    server.listen(1234, '127.0.0.1')
    await once(server, 'listening')
    const sample = await waitFor('ready', (sample) => sample.local.state === 'ready')
    assert.deepEqual(Object.keys(sample).sort(), ['local', 'pod_uid', 'server_id', 'world'])
    assert.deepEqual(sample.world, { name: 'Moon' })
    router(start, 'ready')
    router(start, '', uid, 'client-ca.crt')
    router(start, 'not ready', '940ad613-7251-46e7-9a43-1285544d78b3')
    router(new Date(Date.now() + 10000).toISOString())

    assert.equal((await unix('GET', '/readyz')).status, 200)
    const response = await unix('POST', '/actions', JSON.stringify({ type: 'set_whitelist', enabled: true }))
    assert.equal(response.status, 202)
    const operation = '/operations/' + JSON.parse(response.body).operation_id
    const sent = async () => JSON.parse((await unix('GET', operation)).body).state === 'sent'
    await waitFor('RCON dispatch', sent)
    const before = (await status()).local.probe_started_at
    await waitFor('a new sample', (s) => s.local.probe_started_at !== before)
    assert.ok(await sent(), 'Slow write should still be in progress')
    console.log('Verified checker readiness, mutual TLS, status isolation and concurrent polling.')
  } finally {
    if (bound) udp.close()
    if (server.listening) server.close()
    if (checker.pid && checker.exitCode === null && checker.signalCode === null) {
      const exited = once(checker, 'exit')
      checker.kill()
      const timer = setTimeout(() => checker.kill('SIGKILL'), 5000)
      try {
        await exited
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const dir = mkdtempSync(join(tmpdir(), 'checker-health-'))
  try {
    await exercise(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
