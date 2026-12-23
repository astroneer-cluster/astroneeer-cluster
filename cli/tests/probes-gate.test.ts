import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import * as https from 'node:https'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, request, type Server } from 'node:http'
import { once } from 'node:events'
import { expect, test } from 'vitest'

const server = 'provisioning-good'
const id = 'router-593c12a4-2467-4321-b41a-2f99a69863c9'
const key = 'provision-start:api-d2b63c17-e567-437d-8561-fd75aac44e8d'
const revision = 'sha256:' + 'a'.repeat(64)

async function listen(app: Server | https.Server) {
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const address = app.address()
  if (!address || typeof address === 'string') throw Error('missing port')
  return address.port
}

test('mTLS authenticates the downstream caller and the upstream Router independently', async () => {
  const { createGate } = await import('../src/exercises/provisioning-response-gate.js')
  const dir = mkdtempSync(join(tmpdir(), 'astro-gate-mtls-'))
  function identity(prefix: string, dns: string) {
    const key = join(dir, prefix + '.key'),
      cert = join(dir, prefix + '.crt')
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
        '/CN=' + dns,
        '-addext',
        'subjectAltName=DNS:' + dns,
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    )
    return { key: readFileSync(key), cert: readFileSync(cert) }
  }
  const servers: https.Server[] = []
  try {
    const router = identity('router', 'astro-router-control.astro-router.svc')
    const proxy = identity('tls', 'gate.test')
    const caller = identity('api', 'api.test')
    const upstreamClient = identity('client', 'gate-client.test')
    writeFileSync(join(dir, 'client-ca.crt'), caller.cert)
    writeFileSync(join(dir, 'ca.crt'), router.cert)
    let hits = 0
    const service = https.createServer(
      { ...router, ca: upstreamClient.cert, requestCert: true, rejectUnauthorized: true },
      (_, res) => {
        hits++
        res.writeHead(204).end()
      },
    )
    servers.push(service)
    const upstream = { hostname: '127.0.0.1', port: await listen(service) }
    const opts = { tlsDir: dir, stateDir: dir, server }
    const app = createGate(opts, upstream)
    servers.push(app)
    const port = await listen(app)
    function get(port: number, creds: Partial<typeof caller>) {
      return new Promise<number | undefined>((resolve, reject) => {
        const call = https.get(
          {
            hostname: '127.0.0.1',
            port,
            servername: 'gate.test',
            path: '/servers/' + server,
            agent: false,
            timeout: 2000,
            ca: proxy.cert,
            ...creds,
          },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode))
          },
        )
        call.on('error', reject).on('timeout', () => call.destroy(Error('Timed out')))
      })
    }
    await expect(get(port, {})).rejects.toThrow()
    await expect(get(port, upstreamClient)).rejects.toThrow()
    expect(hits).toBe(0)
    expect(await get(port, caller)).toBe(204)
    writeFileSync(join(dir, 'ca.crt'), caller.cert)
    const untrusted = createGate(opts, upstream)
    servers.push(untrusted)
    await expect(get(await listen(untrusted), caller)).rejects.toThrow()
    expect(hits).toBe(1)
  } finally {
    for (const item of servers) item.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 15000)

test('only the committed fixture start reply is withheld until release', async () => {
  const { gateHandler } = await import('../src/exercises/provisioning-response-gate.js')
  const dir = mkdtempSync(join(tmpdir(), 'astro-gate-'))
  const calls: { path: string; key: string | undefined; body: string }[] = []
  const router = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(204).end()
      return
    }
    let body = ''
    for await (const c of req) body += c
    calls.push({ path: req.url!, key: req.headers['idempotency-key']?.toString(), body })
    if (req.headers.authorization) {
      res.writeHead(403).end()
      return
    }
    if (req.url === '/servers/large/start') {
      res.writeHead(202).end('x'.repeat(65537))
      return
    }
    res.writeHead(202, { 'Content-Type': 'application/json', Location: '/operations/' + id }).end(
      JSON.stringify({
        server_id: req.url!.split('/')[2],
        operation_id: id,
        state: 'queued',
        action: 'start',
        route_revision: JSON.parse(body).route_revision,
        registration_uid: 'fixture-uid',
      }),
    )
  })
  const target = await listen(router)
  const gate = createServer(
    gateHandler(server, dir, (opts, cb) => request({ ...opts, host: '127.0.0.1', port: target }, cb)),
  )
  try {
    const port = await listen(gate)
    function send(path: string, body?: string, actor = 'astro-provisioner') {
      return new Promise<{ status: number | undefined; body: string; location?: string }>(
        (resolve, reject) => {
          const call = request(
            {
              hostname: '127.0.0.1',
              port,
              path,
              agent: false,
              timeout: 2000,
              method: body ? 'POST' : 'GET',
              headers: {
                'Content-Type': 'application/json',
                'X-Astro-Actor': actor,
                'X-Astro-Permission': 'operate',
                'X-Astro-Server-Id': server,
                'Idempotency-Key': key,
                Authorization: 'Bearer private',
              },
            },
            (res) => {
              let out = ''
              res.on('data', (c) => (out += c))
              res.on('end', () =>
                resolve({ status: res.statusCode, body: out, location: res.headers.location }),
              )
            },
          )
          call.on('error', reject).on('timeout', () => call.destroy(Error('Timeout')))
          call.end(body)
        },
      )
    }
    const payload = JSON.stringify({ route_revision: revision })
    const path = '/servers/' + server + '/start'
    const longest = 'provisioning-' + 'a'.repeat(27)
    for (const name of [server, longest]) expect((await send('/servers/' + name)).status).toBe(204)
    for (const name of [longest + 'a', longest.slice(0, -1) + '-', '../servers/foo'])
      expect((await send('/servers/' + name)).status).toBe(404)
    expect((await send('/servers/provisioning-second/start', payload)).status).toBe(202)
    expect((await send('/servers/large/start', payload)).status).toBe(502)
    expect((await send(path, 'x'.repeat(513))).status).toBe(400)
    await expect(send(path, payload, 'other')).rejects.toMatchObject({ code: 'ECONNRESET' })
    await expect(send(path, payload)).rejects.toMatchObject({ code: 'ECONNRESET' })
    expect(calls.at(-1)).toEqual({ path, key, body: payload })
    writeFileSync(join(dir, 'release'), '')
    const replay = await send(path, payload)
    expect(replay.status).toBe(202)
    expect(replay.location).toBe('/operations/' + id)
    expect(JSON.parse(replay.body).operation_id).toBe(id)
    const raw = readFileSync(join(dir, 'events.jsonl'), 'utf8')
    expect(raw).not.toContain(key)
    expect(raw).not.toContain('private')
    expect(
      raw
        .trim()
        .split('\n')
        .map((entry) => JSON.parse(entry)),
    ).toEqual(
      ['dropped', 'forwarded'].map((decision) => ({
        server_id: server,
        operation_id: id,
        decision,
        key_sha256: createHash('sha256').update(key).digest('hex'),
        registration_uid: 'fixture-uid',
        status: 202,
        route_revision: revision,
      })),
    )
  } finally {
    gate.close()
    router.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gate refuses an unrelated world, an invalid ID and a stale release before binding', async () => {
  const { main } = await import('../src/exercises/provisioning-response-gate.js')
  const dir = mkdtempSync(join(tmpdir(), 'astro-gate-'))
  try {
    const args = ['--state-dir', dir, '--tls-dir', dir, '--server']
    for (const bad of ['factory', 'provisioning-test-', 'provisioning-' + 'a'.repeat(28)])
      await expect(main([...args, bad])).rejects.toThrow(/fixture/)
    writeFileSync(join(dir, 'release'), '')
    await expect(main([...args, server])).rejects.toThrow(/fresh/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
