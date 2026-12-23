// Dependency-free Node 24 fixture for an isolated provisioning cluster.
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function section(path: string, name: string) {
  const entries = new Map<string, string>()
  let current = false
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^[;#]/.test(line)) continue
    if (line.startsWith('[')) {
      current = line === '[' + name + ']'
      continue
    }
    if (!current) continue
    const at = line.search(/[:=]/)
    if (at < 1) throw Error('Malformed fixture setting')
    const key = line.slice(0, at).trim().toLowerCase()
    if (entries.has(key)) throw Error('Duplicate fixture setting')
    entries.set(key, line.slice(at + 1).trim())
  }
  return entries
}
function port(value: string | undefined) {
  const n = Number(value)
  if (!value || !/^\d+$/.test(value) || !Number.isInteger(n) || n < 1 || n > 65535)
    throw Error('Invalid fixture port')
  return n
}
function settings(saved: string) {
  const config = join(saved, 'Config/WindowsServer')
  const url = section(join(config, 'Engine.ini'), 'URL')
  const rcon = section(join(config, 'AstroServerSettings.ini'), '/Script/Astro.AstroServerSettings')
  const password = rcon.get('consolepassword')
  if (!password) throw Error('Fixture needs a provisioned RCON password')
  return { udpPort: port(url.get('port')), rconPort: port(rcon.get('consoleport') ?? '1234'), password }
}

function handle(socket: Socket, password: string, world: string) {
  const replies = new Map<string, unknown>([
    ['DSServerStatistics', { build: 'mock', serverName: world, saveGameName: world }],
    ['DSListPlayers', { playerInfo: [] }],
    ['DSListGames', { activeSaveName: world, gameList: [] }],
  ])
  socket.setTimeout(5000, () => socket.destroy())
  socket.on('error', () => socket.destroy())
  let authenticated = false,
    buffer = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk) => {
    buffer += chunk
    while (buffer.includes('\n')) {
      const at = buffer.indexOf('\n')
      if (at > 4096) return socket.destroy()
      const command = buffer.slice(0, at).trim()
      buffer = buffer.slice(at + 1)
      if (!authenticated) {
        if (command !== password) return socket.end()
        authenticated = true
        continue
      }
      if (!replies.has(command)) return socket.end()
      socket.write(JSON.stringify(replies.get(command)))
    }
    if (buffer.length > 4096) socket.destroy()
  })
}
export async function serve(saved: string, serverId: string, bindAddress = '0.0.0.0') {
  const { udpPort, rconPort, password } = settings(saved)
  // Retain the identity on the claim across restarts. Never adopt a different world.
  const identity = join(saved, 'mock-world.txt')
  try {
    writeFileSync(identity, serverId, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const world = readFileSync(identity, 'utf8').trim()
  if (!world || world !== serverId) throw Error("Fixture received another world's claim")
  const udp = createSocket('udp4')
  const rcon = createServer((socket) => handle(socket, password, world))
  const prefix = Buffer.from(world + ':')
  udp.on('message', (payload, peer) =>
    udp.send(Buffer.concat([prefix, payload.subarray(0, 1024)]), peer.port, peer.address),
  )
  rcon.listen(rconPort, '127.0.0.1')
  await once(rcon, 'listening')
  try {
    udp.bind(udpPort, bindAddress)
    await once(udp, 'listening')
  } catch (error) {
    rcon.close()
    throw error
  }
  return async () => {
    await Promise.all([
      new Promise<void>((done) => udp.close(done)),
      new Promise<void>((done) => rcon.close(() => done())),
    ])
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await serve('/astrotux/AstroneerServer/Astro/Saved', hostname().replace(/-0$/, ''))
}
