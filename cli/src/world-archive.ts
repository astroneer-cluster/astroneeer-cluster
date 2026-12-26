import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createGunzip } from 'node:zlib'
import { messages } from './messages/index.js'

export type Save = { file: string; name: string; date: string; size: number; sha256: string; data?: Buffer }
export type World = { folder: string; server: string; active?: string; settings?: Buffer; saves: Save[] }

const block = 512
const small = 1024 * 1024
const large = 1024 * 1024 * 1024

function decimal(field: Buffer) {
  // GNU tar stores sizes of 8 GiB and more in binary. No file that this module keeps is that large.
  if (field[0] & 0x80) return Number(field.subarray(4).readBigUInt64BE())
  const text = field
    .toString('latin1')
    .replace(/[\0 ]+$/, '')
    .trim()
  return /^[0-7]+$/.test(text) ? parseInt(text, 8) : NaN
}
function terminated(field: Buffer) {
  const end = field.indexOf(0)
  return end < 0 ? field : field.subarray(0, end)
}

function valid(header: Buffer) {
  let sum = 0
  for (let i = 0; i < block; i++) sum += i >= 148 && i < 156 ? 32 : header[i]
  return sum === decimal(header.subarray(148, 156))
}

/** Reads the records "LENGTH KEY=VALUE\n" of a pax header. */
function extended(data: Buffer) {
  const found: Record<string, string> = {}
  for (let at = 0; at < data.length;) {
    const space = data.indexOf(32, at)
    const length = Number(data.subarray(at, space).toString())
    if (space < 0 || !Number.isInteger(length) || length < 5 || at + length > data.length) throw Error()
    const record = data.subarray(space + 1, at + length - 1).toString()
    found[record.slice(0, record.indexOf('='))] = record.slice(record.indexOf('=') + 1)
    at += length
  }
  return found
}

type Entry = { path: string; size: number; read: (use: (part: Buffer) => void) => Promise<void> }

/** Yields the regular files of a tar.gz archive. The whole archive is read, so its checksum is verified. */
async function* files(path: string): AsyncGenerator<Entry> {
  const input = createReadStream(path)
  const stream = createGunzip()
  input.on('error', (error) => stream.destroy(error))
  input.pipe(stream)
  const chunks = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  let rest: Buffer = Buffer.alloc(0)
  async function pass(size: number, use?: (part: Buffer) => void) {
    while (size > 0) {
      if (!rest.length) {
        const next = await chunks.next()
        if (next.done) throw Error()
        rest = next.value
        continue
      }
      const part = rest.subarray(0, size)
      rest = rest.subarray(part.length)
      size -= part.length
      use?.(part)
    }
  }
  async function take(size: number) {
    const parts: Buffer[] = []
    await pass(size, (part) => parts.push(part))
    return Buffer.concat(parts)
  }
  let next: Record<string, string> = {}
  try {
    for (;;) {
      const header = await take(block)
      if (header.every((byte) => byte === 0)) break
      if (!valid(header)) throw Error()
      const type = String.fromCharCode(header[156] || 48)
      const stored =
        'size' in next && type !== 'x' && type !== 'L'
          ? Number(next.size)
          : decimal(header.subarray(124, 136))
      if (!Number.isSafeInteger(stored) || stored < 0) throw Error()
      const padding = (block - (stored % block)) % block
      if (type === 'x' || type === 'L') {
        if (stored > small) throw Error()
        const data = await take(stored)
        await pass(padding)
        next = type === 'x' ? { ...next, ...extended(data) } : { ...next, path: terminated(data).toString() }
        continue
      }
      const prefix =
        header.toString('latin1', 257, 263) === 'ustar\0'
          ? terminated(header.subarray(345, 500)).toString()
          : ''
      const path = next.path ?? (prefix && prefix + '/') + terminated(header.subarray(0, 100)).toString()
      let left = stored
      if (type === '0' || type === '7')
        yield {
          path,
          size: stored,
          read: async (use) => {
            await pass(left, use)
            left = 0
          },
        }
      await pass(left)
      await pass(padding)
      if (type !== 'g' && type !== 'K') next = {}
    }
    while (!(await chunks.next()).done);
  } finally {
    input.destroy()
    stream.destroy()
  }
}

function settingsText(data: Buffer) {
  const mark = data.subarray(0, 2).toString('hex')
  if (mark === 'feff' && data.length % 2 === 0) return Buffer.from(data).swap16().toString('utf16le')
  return data.toString(mark === 'fffe' ? 'utf16le' : 'utf8')
}

/** Whether two settings files differ in nothing but the name of the active save, which a restore writes. */
export function sameSettings(a: Buffer, b: Buffer) {
  const rest = (data: Buffer) =>
    settingsText(data).replace(/(?<![^\r\n])[ \t]*ActiveSaveFileDescriptiveName[ \t]*=[^\r\n]*(\r?\n)?/gi, '')
  return rest(a) === rest(b)
}

/**
 * Lists the worlds in a backup of astroctl, of the uninstaller or of a tar command. All of them keep the folder
 * saved-ID-0 of the claim. Only the saves of the server or folder to keep stay in memory.
 */
export async function readWorlds(file: string, keep?: string): Promise<World[]> {
  const worlds = new Map<string, World>()
  try {
    for await (const entry of files(file)) {
      const parts = entry.path.split('/')
      const at = parts.findIndex(
        (part, i) => /(?:^|_)saved-[a-z][a-z0-9-]*-0$/.test(part) && parts[i + 1] === 'world',
      )
      if (at < 0) continue
      const folder = parts[at]
      const server = /(?:^|_)saved-([a-z][a-z0-9-]*)-0$/.exec(folder)![1]
      const world: World = worlds.get(folder) ?? { folder, server, active: undefined, saves: [] }
      worlds.set(folder, world)
      const kept = keep === server || keep === folder
      const inside = parts.slice(at + 2)
      const name = inside.at(-1)!
      if (inside.join('/') === 'Config/WindowsServer/AstroServerSettings.ini' && entry.size <= small) {
        const data: Buffer[] = []
        await entry.read((part) => data.push(part))
        const settings = Buffer.concat(data)
        const value = /(?<![^\r\n])[ \t]*ActiveSaveFileDescriptiveName[ \t]*=[ \t]*"?([^\r\n"]*)/i.exec(
          settingsText(settings),
        )
        world.active = value?.[1].trim() || undefined
        world.settings = settings
      } else if (
        inside.length === 2 &&
        inside[0] === 'SaveGames' &&
        /^[^.\x00-\x1f\x7f\\][^\x00-\x1f\x7f\\]*\.savegame$/.test(name)
      ) {
        if (entry.size > large) throw Error()
        // An empty file is no saved game.
        if (!entry.size) continue
        const hash = createHash('sha256')
        const data: Buffer[] = []
        await entry.read((part) => {
          hash.update(part)
          if (kept) data.push(Buffer.from(part))
        })
        const label = name.slice(0, -'.savegame'.length).split('$')
        // A later copy of the same file replaces the earlier one, as in tar.
        world.saves = world.saves.filter((save) => save.file !== name)
        world.saves.push({
          file: name,
          name: label[0],
          date: label.length > 1 ? label.at(-1)! : '',
          size: entry.size,
          sha256: hash.digest('hex'),
          ...(kept ? { data: Buffer.concat(data) } : {}),
        })
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    throw Error(
      /^(ENOENT|EACCES|EPERM|EISDIR)$/.test(code)
        ? messages.world.unreadable(file)
        : messages.world.damaged(file),
    )
  }
  return [...worlds.values()]
}

export function pickWorld(worlds: World[], server: string, from?: string): World {
  const wanted = from ?? server
  const found = worlds.filter((world) => world.server === wanted || world.folder === wanted)
  if (!found.length)
    throw Error(
      worlds.length
        ? messages.world.otherServer(wanted, worlds.map((world) => world.server).join(', '))
        : messages.world.noWorld,
    )
  if (found.length > 1)
    throw Error(messages.world.twice(wanted, found.map((world) => world.folder).join(', ')))
  if (!found[0].saves.length) throw Error(messages.world.noSave(wanted))
  return found[0]
}

const newest = (a: Save, b: Save) => (b.date > a.date ? b : a)
/** The save that the game loads: the newest file of the active name, or the newest file of all. */
export function activeSave(world: World): Save {
  const named = world.saves.filter((save) => save.name === world.active)
  return (named.length ? named : world.saves).reduce(newest)
}
