// Mounted in an isolated Node init container. No dependencies or network access.
import { randomBytes, randomUUID } from 'node:crypto'
import {
  realpathSync,
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { isIPv4 } from 'node:net'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

function patch(input: Buffer, section: string, key: string, value: string, keep = false) {
  const marker = input.subarray(0, 2).toString('hex')
  const utf16 = marker === 'fffe' || marker === 'feff'
  const bom = input.subarray(0, utf16 ? 2 : input.subarray(0, 3).toString('hex') === 'efbbbf' ? 3 : 0)
  const text = new TextDecoder(utf16 ? (marker === 'fffe' ? 'utf-16le' : 'utf-16be') : 'utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(input.subarray(bom.length))
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  let result = '',
    active = false,
    found = false,
    assigned = false
  function append(line: string) {
    if (result && !/[\r\n]$/.test(result)) result += newline
    result += line + newline
  }
  const assignment = new RegExp('^([ \\t]*)' + key + '[ \\t]*=', 'i')
  for (let line of text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []) {
    const header = /^\s*\[([^\[\]]+)\]\s*(?:[;#][^\r\n]*)?\s*$/.exec(line)
    if (header) {
      if (active && !assigned) append(key + '=' + value)
      active = header[1].toLowerCase() === section.toLowerCase()
      found ||= active
      assigned = false
    } else if (active) {
      const match = assignment.exec(line)
      if (match) {
        assigned = true
        if (!keep || !line.slice(match[0].length).trim())
          line = match[1] + key + '=' + value + (line.match(/[\r\n]*$/)?.[0] ?? '')
      }
    }
    result += line
  }
  if (!found) append('[' + section + ']')
  if (!found || (active && !assigned)) append(key + '=' + value)
  const data = Buffer.from(result, utf16 ? 'utf16le' : 'utf8')
  return Buffer.concat([bom, marker === 'feff' ? data.swap16() : data])
}

export function configure(dir: string, ip: string, port: number, rcon = false) {
  if (
    !isIPv4(ip) ||
    parseInt(ip, 10) === 0 ||
    parseInt(ip, 10) >= 224 ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw Error('Invalid endpoint')
  for (const path of [dirname(dir), dir]) {
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (entry && !entry.isDirectory()) throw Error('Invalid settings directory')
  }
  mkdirSync(dir, { recursive: true, mode: 0o770 })
  const settings = '/Script/Astro.AstroServerSettings'
  const changes = ['Engine.ini', 'AstroServerSettings.ini'].map((name) => {
    const path = join(dir, name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw Error('Invalid settings file')
    const before = stat ? readFileSync(path) : Buffer.alloc(0)
    let after =
      name === 'Engine.ini'
        ? patch(before, 'URL', 'Port', String(port))
        : patch(before, settings, 'PublicIP', ip)
    if (name === 'AstroServerSettings.ini' && rcon) {
      after = patch(after, settings, 'ConsolePort', '1234')
      after = patch(after, settings, 'ConsolePassword', randomBytes(24).toString('hex'), true)
    }
    return { path, before, after, mode: stat ? stat.mode & 0o777 : 0o660 }
  })
  for (const { path, before, after, mode } of changes) {
    if (before.equals(after)) continue
    const stage = path + '.' + randomUUID()
    const fd = openSync(stage, 'wx', 0o600)
    try {
      try {
        writeFileSync(fd, after)
        fchmodSync(fd, mode)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(stage, path)
    } finally {
      rmSync(stage, { force: true })
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.umask(0o007)
    const { values } = parseArgs({
      options: {
        'config-dir': { type: 'string' },
        'public-ip': { type: 'string' },
        'public-port': { type: 'string' },
        'initialize-rcon': { type: 'boolean' },
      },
    })
    if (!values['config-dir'] || !values['public-ip'] || !/^[1-9]\d*$/.test(values['public-port'] ?? ''))
      throw Error()
    configure(
      values['config-dir'],
      values['public-ip'],
      Number(values['public-port']),
      values['initialize-rcon'],
    )
  } catch {
    console.error('Unable to configure the game endpoint.')
    process.exitCode = 1
  }
}
