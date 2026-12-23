/** Disposable mTLS Router proxy for simulating a lost committed first-start response. */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import type { ClientRequest, IncomingMessage, RequestListener, RequestOptions } from 'node:http'
import { createServer, request } from 'node:https'
import { join } from 'node:path'
import { Command } from 'commander'

export const fixtureId = /^provisioning-[a-z0-9](?:[a-z0-9-]{0,25}[a-z0-9])?$/
const serverId = '[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?'
const routerId = 'router-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const reads = new RegExp('^/(?:servers/' + serverId + '|operations/' + routerId + ')$')
const actions = new RegExp('^/servers/' + serverId + '/(?:start|stop)$')
const forwarded = [
  'content-type',
  'idempotency-key',
  'x-astro-actor',
  'x-astro-permission',
  'x-astro-server-id',
]
type Connect = (opts: RequestOptions, onResponse: (response: IncomingMessage) => void) => ClientRequest

/** Record only validated metadata. A synchronous release check and append serialize simultaneous responses. */
function release(dir: string, fixture: string, req: IncomingMessage, status: number, body: Buffer) {
  const value = JSON.parse(body.toString('utf8'))
  const key = req.headers['idempotency-key']
  if (
    typeof key !== 'string' ||
    !/^[!-~]+$/.test(key) ||
    req.headers['x-astro-actor'] !== 'astro-provisioner' ||
    value.server_id !== fixture ||
    value.action !== 'start' ||
    typeof value.operation_id !== 'string' ||
    !new RegExp('^' + routerId + '$').test(value.operation_id) ||
    typeof value.registration_uid !== 'string' ||
    !/^[A-Za-z0-9-]{1,128}$/.test(value.registration_uid) ||
    typeof value.route_revision !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(value.route_revision)
  )
    return false
  const released = statSync(join(dir, 'release'), { throwIfNoEntry: false })?.isFile() === true
  const event = {
    decision: released ? 'forwarded' : 'dropped',
    key_sha256: createHash('sha256').update(key, 'ascii').digest('hex'),
    operation_id: value.operation_id,
    registration_uid: value.registration_uid,
    route_revision: value.route_revision,
    server_id: fixture,
    status,
  }
  appendFileSync(join(dir, 'events.jsonl'), JSON.stringify(event) + '\n', { mode: 0o600 })
  return released
}

export function gateHandler(fixture: string, dir: string, connect: Connect): RequestListener {
  return (req, res) => {
    const path = req.url ?? ''
    if (!((req.method === 'GET' && reads.test(path)) || (req.method === 'POST' && actions.test(path)))) {
      res.writeHead(404).end()
      return
    }
    const length = Number(req.headers['content-length'] ?? '0')
    if (
      req.headers['transfer-encoding'] !== undefined ||
      !Number.isInteger(length) ||
      length < 0 ||
      length > 512
    ) {
      res.writeHead(400).end()
      return
    }
    const headers: Record<string, string> = { 'Content-Length': String(length) }
    for (const name of forwarded) {
      const values = req.headersDistinct[name]
      if (values && values.length !== 1) {
        res.writeHead(400).end()
        return
      }
      if (values) headers[name] = values[0]
    }
    const upstream = connect({ method: req.method, path, headers, agent: false }, (response) => {
      const chunks: Buffer[] = []
      let size = 0
      const status = response.statusCode!
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > 64 * 1024) {
          res.writeHead(502).end()
          response.destroy()
        } else chunks.push(chunk)
      })
      response.on('error', () => {
        if (!res.writableEnded) res.destroy()
      })
      response.on('end', () => {
        if (res.writableEnded) return
        try {
          const body = Buffer.concat(chunks)
          if (
            req.method === 'POST' &&
            path === '/servers/' + fixture + '/start' &&
            [200, 202].includes(status) &&
            !release(dir, fixture, req, status, body)
          ) {
            res.destroy()
            return
          }
          for (const name of ['content-type', 'location']) {
            const value = response.headers[name]
            if (value !== undefined) res.setHeader(name, value)
          }
          res.writeHead(status, { 'Content-Length': body.length }).end(body)
        } catch {
          res.destroy()
        }
      })
    })
    upstream.on('error', () => {
      if (!res.writableEnded) res.destroy()
    })
    upstream.setTimeout(2500, () => upstream.destroy())
    req.on('error', () => upstream.destroy())
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  }
}

type GateOptions = { server: string; tlsDir: string; stateDir: string }
const routerDns = 'astro-router-control.astro-router.svc'
export function createGate(opts: GateOptions, upstream: { hostname: string; port: number }) {
  if (!fixtureId.test(opts.server)) throw Error('Use a disposable provisioning fixture ID')
  mkdirSync(opts.stateDir, { mode: 0o700, recursive: true })
  if (['release', 'events.jsonl'].some((name) => existsSync(join(opts.stateDir, name))))
    throw Error('Use fresh response gate state')
  const read = (name: string) => readFileSync(join(opts.tlsDir, name))
  const client = {
    ...upstream,
    servername: routerDns,
    ca: read('ca.crt'),
    cert: read('client.crt'),
    key: read('client.key'),
    rejectUnauthorized: true,
  }
  const server = createServer(
    {
      ca: read('client-ca.crt'),
      cert: read('tls.crt'),
      key: read('tls.key'),
      requestCert: true,
      rejectUnauthorized: true,
      requestTimeout: 5000,
      headersTimeout: 5000,
    },
    gateHandler(opts.server, opts.stateDir, (args, cb) => request({ ...args, ...client }, cb)),
  )
  server.setTimeout(5000)
  return server
}

export async function main(argv: string[]) {
  const opts = new Command('provisioning-response-gate')
    .description('Test-only mTLS Router gate for one disposable server')
    .requiredOption('--server <name>')
    .requiredOption('--tls-dir <directory>')
    .requiredOption('--state-dir <directory>')
    .parse(argv, { from: 'user' })
    .opts<GateOptions>()
  const server = createGate(opts, { hostname: routerDns, port: 8443 })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).once('close', resolve)
    server.listen(8443, '0.0.0.0')
  })
}
