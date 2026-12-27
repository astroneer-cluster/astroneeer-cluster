import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { messages } from './messages/index.js'

type Route = { server_id: string; endpoint: string; listener_port: number; game_service_port: number }

// The installer's answers contain only server IDs and UDP ports. Never source them as shell code.
function read(file: string) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024) throw Error(messages.world.inventory)
  return readFileSync(file, 'utf8')
}

function inventory(text: string, server: string, routes: Route[]) {
  const rows = text.trimEnd().split('\n')
  const count = routes.length
  if (count < 1 || count > 128 || rows.shift() !== 'SERVER_COUNT=' + count)
    throw Error(messages.world.inventory)
  const ids = new Set<string>()
  const ports = new Set<number>()
  const remaining: string[] = []
  let removed = ''
  const check = (id: string, port: number) => {
    if (
      !/^[a-z](?:[a-z0-9-]*[a-z0-9])?$/.test(id) ||
      id.length > 15 ||
      id.includes('--') ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      ids.has(id) ||
      ports.has(port)
    )
      throw Error(messages.world.inventory)
    ids.add(id)
    ports.add(port)
  }
  for (let n = 1; n <= count; n++) {
    const id = rows.shift()?.match(new RegExp('^SERVER_' + n + '_ID=([a-z0-9-]+)$'))?.[1]
    const route = routes.find((r) => r.server_id === id)
    if (!id || !route) throw Error(messages.world.inventory)
    const port = route.listener_port
    check(id, port)
    if (
      route.game_service_port !== port ||
      !route.endpoint.endsWith(':' + port) ||
      rows.shift() !== 'PORT_' + id + '=' + port
    )
      throw Error(messages.world.inventory)
    if (id === server) removed = 'RETIRED_' + id + '=' + port
    else remaining.push('SERVER_' + (remaining.length / 2 + 1) + '_ID=' + id, 'PORT_' + id + '=' + port)
  }
  if (!removed) throw Error(messages.world.inventory)
  // The installer grants its viewer access only to the original first server.
  // A deleted first server must never silently transfer that grant to the next one.
  const viewer = rows[0]?.startsWith('VIEWER_ID=') ? rows.shift()! : 'VIEWER_ID=' + [...ids][0]
  for (const row of rows) {
    const match = /^RETIRED_([a-z0-9-]+)=([1-9][0-9]{0,4})$/.exec(row)
    if (!match) throw Error(messages.world.inventory)
    check(match[1], Number(match[2]))
  }
  if (!ids.has(viewer.slice('VIEWER_ID='.length))) throw Error(messages.world.inventory)
  return ['SERVER_COUNT=' + (count - 1), ...remaining, viewer, ...rows, removed, ''].join('\n')
}

export function installer(home: string, server: string, routes: Route[]) {
  const dir = join(home, 'setup')
  const file = join(dir, 'servers.env')
  if (!lstatSync(dir).isDirectory()) throw Error(messages.world.inventory)
  const before = read(file)
  const after = inventory(before, server, routes)
  return () => {
    const tmp = join(dir, '.servers-' + randomUUID())
    writeFileSync(tmp, after, { flag: 'wx', mode: 0o600, flush: true })
    try {
      if (read(file) !== before) throw Error(messages.world.inventory)
      renameSync(tmp, file)
    } catch (error) {
      unlinkSync(tmp)
      throw error
    }
  }
}
