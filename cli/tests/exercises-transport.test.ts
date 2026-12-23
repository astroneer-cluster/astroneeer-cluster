import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { createServer } from 'node:https'
import { createSocket } from 'node:dgram'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { Management, UnexpectedStatus } from '../src/exercises/management-client.js'
import { main as verify } from '../src/exercises/verify-management.js'
import { probe, main as relay } from '../src/exercises/verify-relay.js'

const home = mkdtempSync(join(tmpdir(), 'lab-test-'))
const ca = join(home, 'ca.crt'),
  key = join(home, 'ca.key'),
  operator = join(home, 'admin'),
  viewer = join(home, 'read')
const creds = { operator, viewer, ca, host: 'lab.test' }
const calls: Array<[string, string, string | undefined]> = []
let server: ReturnType<typeof createServer>, port: number
beforeAll(async () => {
  writeFileSync(operator, 'A'.repeat(48), { mode: 0o600 })
  writeFileSync(viewer, 'B'.repeat(48), { mode: 0o600 })
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=lab.test',
      '-addext',
      'subjectAltName=DNS:lab.test',
      '-keyout',
      key,
      '-out',
      ca,
    ],
    { stdio: 'ignore' },
  )
  server = createServer({ cert: readFileSync(ca), key: readFileSync(key) }, (req, res) => {
    const id = req.url!.split('/')[2]
    const access = req.headers.authorization?.slice(7, 8)
    calls.push([id, req.headers.host!, access])
    if (id !== 'cache') res.setHeader('cache-control', 'no-store')
    if (id === 'redirect') res.setHeader('location', 'https://other.test/')
    res.statusCode =
      id === 'redirect'
        ? 302
        : !access
          ? 401
          : access === 'B' && id === 'second'
            ? 403
            : id === 'unregistered'
              ? 404
              : 200
    res.end(JSON.stringify({ server_id: id }))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const bound = server.address()
  if (!bound || typeof bound === 'string') throw Error('TLS fixture')
  port = bound.port
})
afterAll(() => {
  server?.close()
  rmSync(home, { recursive: true, force: true })
})
describe('management exercise', () => {
  it('keeps the TLS name on a loopback forward, and exercises each grant independently', async () => {
    calls.length = 0
    await verify([
      '--host',
      'lab.test',
      '--address',
      '127.0.0.1',
      '--port',
      String(port),
      '--operator',
      operator,
      '--viewer',
      viewer,
      '--ca',
      ca,
    ])
    expect(calls.map(([id, , access]) => [id, access])).toEqual([
      ['factory', undefined],
      ['factory', 'B'],
      ['second', 'B'],
      ['unregistered', 'A'],
      ['second', 'A'],
      ['factory', 'A'],
    ])
    expect(calls.every(([, host]) => host.split(':')[0] === 'lab.test')).toBe(true)
  })
  it('rejects repeated credentials, redirects, absent cache policy and wrong hostname', async () => {
    expect(() => new Management({ ...creds, viewer: operator }, '127.0.0.1', port)).toThrow()
    const client = new Management(creds, '127.0.0.1', port)
    await expect(client.request('GET', '/api/cache/status', 200, client.operator)).rejects.toThrow(/cache/i)
    await expect(client.request('GET', '/api/redirect/status', 200, client.operator)).rejects.toBeInstanceOf(
      UnexpectedStatus,
    )
    await expect(client.request('GET', 'https://other.test', 200, client.operator)).rejects.toThrow()
    const wrong = new Management({ ...creds, host: 'other.test' }, '127.0.0.1', port)
    await expect(wrong.request('GET', '/api/a/status', 200, client.operator)).rejects.toThrow()
  })
})
it('checks UDP nonce and world identity, even a reply to a blocked endpoint fails', async () => {
  const socket = createSocket('udp4')
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve))
  const address: [string, number] = ['127.0.0.1', socket.address().port]
  socket.on('message', (msg, peer) =>
    socket.send(Buffer.concat([Buffer.from('factory:'), msg]), peer.port, peer.address),
  )
  try {
    await probe([['factory', address]])
    await expect(probe([['second', address]])).rejects.toThrow(/Incorrect/)
    await expect(probe([['factory', address]], ['factory'])).rejects.toThrow(/Unexpected/)
    await expect(relay(['--shared', 'localhost', '--factory-port', '1234'])).rejects.toThrow()
  } finally {
    socket.close()
  }
})
