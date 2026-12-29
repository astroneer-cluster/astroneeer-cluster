// The only upstream is this title's PlayFab API. Never derive a destination from a request.
import dns from 'node:dns/promises'
import { readFileSync, realpathSync } from 'node:fs'
import https from 'node:https'
import { BlockList, isIPv4 } from 'node:net'
import { pathToFileURL } from 'node:url'

export const playfab = '5ea1.playfabapi.com'
const blocked = new BlockList()
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [address, prefix] = cidr.split('/')
  blocked.addSubnet(address, Number(prefix))
}

export function publicAddress(address) {
  return isIPv4(address) && !blocked.check(address)
}

// Use a closed vocabulary. Each field on a rejected request is untrusted.
const operations = new Map([
  ['/healthstatus', 'health'],
  ['/Client/LoginWithCustomID', 'login'],
  ['/Client/GetCurrentGames', 'lobbies'],
  ['/Client/ExecuteCloudScript', 'cloud-script'],
  ['/Client/GetTitleData', 'title-data'],
  ['/Server/RegisterGame', 'register-game'],
  ['/Server/RefreshGameServerInstanceHeartbeat', 'heartbeat'],
])

// The Windows client joins its base URL and Client path with a second slash.
function target(url) {
  return url.startsWith('//Client/') ? url.slice(1) : url
}

export function operation(url) {
  return operations.get(target(url).split('?', 1)[0]) ?? 'other'
}

export function refusal(req) {
  const host = req.headers.host?.toLowerCase()
  if (!req.socket.servername || req.socket.servername.toLowerCase() !== playfab) return 'sni'
  if (![playfab, playfab + ':443'].includes(host)) return 'authority'
  if (req.method === 'GET') return req.url === '/healthstatus' ? null : 'health-path'
  if (req.method !== 'POST') return 'method'
  if (!/^\/Client\/[A-Za-z0-9]+$/.test(target(req.url).split('?', 1)[0])) return 'client-path'
  if (req.url.includes('?') && !/^\?sdk=[A-Za-z0-9.+_-]+$/.test(req.url.slice(req.url.indexOf('?'))))
    return 'query'
  return null
}

function fail(res, status) {
  console.warn('PlayFab gateway response', status)
  if (res.headersSent) res.destroy()
  else res.writeHead(status, { connection: 'close' }).end()
}

export async function forward(req, res) {
  const reason = refusal(req)
  if (reason) {
    console.warn('PlayFab denied', operation(req.url), reason)
    return fail(res, 403)
  }
  // Resolve on each request and use the exact address we checked. Client keep-alive
  // can survive rotation. No upstream socket or DNS grant outlives its request.
  const addresses = await dns.resolve4(playfab)
  if (!addresses.length || !addresses.every(publicAddress)) return fail(res, 502)
  if (res.destroyed) return
  const headers = { host: playfab }
  for (const name of [
    'accept',
    'content-type',
    'content-length',
    'user-agent',
    'x-playfabsdk',
    'x-authorization',
    'x-entitytoken',
    'x-playfab-reporterrorassuccess',
  ]) {
    if (req.headers[name]) headers[name] = req.headers[name]
  }
  const upstream = https.request(
    {
      hostname: addresses[0],
      servername: playfab,
      agent: false,
      headers,
      method: req.method,
      path: target(req.url),
      signal: AbortSignal.timeout(15000),
    },
    (response) => {
      console.log('PlayFab upstream', operation(req.url), response.statusCode)
      const headers = { 'content-type': response.headers['content-type'] ?? 'application/json' }
      res.writeHead(response.statusCode, headers)
      response.on('error', () => res.destroy())
      response.pipe(res)
    },
  )
  upstream.on('error', () => fail(res, 502))
  res.on('close', () => upstream.destroy())
  req.pipe(upstream)
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const server = https.createServer(
    {
      cert: readFileSync('/tls/tls.crt'),
      key: readFileSync('/tls/tls.key'),
      requestTimeout: 15000,
      headersTimeout: 10000,
    },
    (req, res) => {
      req.on('error', () => res.destroy())
      forward(req, res).catch(() => fail(res, 502))
    },
  )
  server.maxConnections = 128
  server.listen(9443, '0.0.0.0')
}
