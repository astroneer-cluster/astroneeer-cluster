import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { activeSave, pickWorld, readWorlds } from '../src/world-archive.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'astroctl-archive-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const settings = 'Config/WindowsServer/AstroServerSettings.ini'
const ini = (name: string) =>
  `[/Script/Astro.AstroServerSettings]\r\nServerPassword=secret\r\nActiveSaveFileDescriptiveName=${name}\r\n`
function world(folder: string, files: Record<string, string | Buffer>) {
  for (const [name, data] of Object.entries(files)) {
    const path = join(dir, folder, 'world', name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
  }
}
function pack(...args: string[]) {
  const file = join(dir, 'backup.tar.gz')
  writeFileSync(file, execFileSync('tar', ['-cz', ...args], { cwd: dir, maxBuffer: 1 << 26 }))
  return file
}
const uninstalled = 'pvc-b839ed63-b377-4c14-b579-8b3c5f508c33_astro-servers_saved-new-world-0'

describe('reading a world archive', () => {
  it('finds the worlds of the uninstaller with long file names, their saves and the active name', async () => {
    const big = Buffer.alloc(3_000_001, 'x')
    const long = 'A'.repeat(90) + '$2026.12.24-10.00.00.savegame'
    world(uninstalled, {
      'SaveGames/SAVE_1$2026.12.25-06.10.27.savegame': big,
      ['SaveGames/' + long]: 'long',
      'SaveGames/notes.txt': 'ignored',
      'Logs/Astro.log': 'ignored',
      [settings]: ini('SAVE_1'),
    })
    world('pvc-1_astro-servers_saved-second-0', { [settings]: ini('SAVE_1') })
    const worlds = await readWorlds(pack(uninstalled, 'pvc-1_astro-servers_saved-second-0'), 'new-world')
    expect(worlds.map(({ folder, server, active }) => ({ folder, server, active }))).toEqual([
      { folder: uninstalled, server: 'new-world', active: 'SAVE_1' },
      { folder: 'pvc-1_astro-servers_saved-second-0', server: 'second', active: 'SAVE_1' },
    ])
    expect(worlds[0].saves).toHaveLength(2)
    const save = worlds[0].saves.find((s) => s.name === 'SAVE_1')!
    expect(save).toMatchObject({ date: '2026.12.25-06.10.27', size: big.length })
    expect(save.data!.equals(big)).toBe(true)
    expect(worlds[0].saves.find((s) => s.file === long)?.data?.toString()).toBe('long')
    expect(worlds[1].saves).toEqual([])
  })

  it.each(['gnu', 'pax', 'ustar'])('reads the %s format', async (format) => {
    world('saved-factory-0', { 'SaveGames/SAVE_1$2026.12.25-06.10.27.savegame': 'data' })
    const [found] = await readWorlds(pack('--format=' + format, './saved-factory-0'), 'factory')
    expect(found.saves[0].data?.toString()).toBe('data')
  })

  it('reads names and settings in UTF-8 and UTF-16', async () => {
    world('saved-factory-0', {
      'SaveGames/기지 1$2026.12.25-06.10.27.savegame': 'data',
      [settings]: Buffer.from('\ufeff' + ini('기지 1'), 'utf16le'),
    })
    const [found] = await readWorlds(pack('saved-factory-0'))
    expect(found).toMatchObject({ active: '기지 1', saves: [{ name: '기지 1' }] })
    expect(found.saves[0].data).toBeUndefined()
  })

  it('rejects damaged, cut and foreign files', async () => {
    world('saved-factory-0', { 'SaveGames/SAVE_1$2026.12.25-06.10.27.savegame': randomBytes(300_000) })
    const file = pack('saved-factory-0')
    const good = readFileSync(file)
    const plain = gunzipSync(good)
    const changed = Buffer.from(plain)
    changed[3] ^= 1
    const broken = Buffer.from(good)
    broken[broken.length - 6] ^= 1
    for (const data of [
      Buffer.alloc(0),
      Buffer.from('not an archive'),
      good.subarray(0, good.length - 20),
      broken,
      gzipSync(changed),
      gzipSync(plain.subarray(0, 1024)),
      gzipSync(Buffer.from('text')),
    ]) {
      writeFileSync(file, data)
      await expect(readWorlds(file)).rejects.toThrow(/damaged|not a tar\.gz/i)
    }
    await expect(readWorlds(join(dir, 'missing.tar.gz'))).rejects.toThrow(/missing\.tar\.gz/)
  })

  it('ignores files outside the save folder of a world', async () => {
    mkdirSync(join(dir, 'other/SaveGames'), { recursive: true })
    writeFileSync(join(dir, 'other/SaveGames/SAVE_1$1.savegame'), 'x')
    world('saved-factory-0', { 'SaveGames/deep/SAVE_1$1.savegame': 'x', 'SAVE_2$1.savegame': 'x' })
    const worlds = await readWorlds(pack('other', 'saved-factory-0'))
    expect(worlds).toEqual([{ folder: 'saved-factory-0', server: 'factory', active: undefined, saves: [] }])
  })
})

describe('choosing a world', () => {
  const save = (name: string, date: string) => ({ file: name, name, date, size: 1, sha256: 'x' })
  const of = (folder: string, server: string) => ({
    folder,
    server,
    active: undefined,
    saves: [save('A', '1')],
  })
  const worlds = [of('pvc-1_saved-factory-0', 'factory'), of('pvc-2_saved-second-0', 'second')]

  it('takes the same server or the one that the operator names', () => {
    expect(pickWorld(worlds, 'factory').server).toBe('factory')
    expect(pickWorld(worlds, 'other', 'second').server).toBe('second')
    expect(pickWorld(worlds, 'other', 'pvc-2_saved-second-0').server).toBe('second')
    expect(() => pickWorld(worlds, 'other')).toThrow(/--from.*factory.*second/s)
    expect(() => pickWorld([], 'factory')).toThrow()
  })

  it('asks for the folder when a server is in the archive twice and refuses a world without saves', () => {
    const twice = [...worlds, of('pvc-3_saved-factory-0', 'factory')]
    expect(() => pickWorld(twice, 'factory')).toThrow(/pvc-1_saved-factory-0.*pvc-3_saved-factory-0/s)
    expect(pickWorld(twice, 'factory', 'pvc-3_saved-factory-0').folder).toBe('pvc-3_saved-factory-0')
    expect(() => pickWorld([{ ...worlds[0], saves: [] }], 'factory')).toThrow(/saved game/)
  })

  it('uses the newest save when the settings name no existing one', () => {
    const saves = [
      save('A', '2026.12.24-10.00.00'),
      save('B', '2026.12.25-09.00.00'),
      save('A', '2026.12.25-08.00.00'),
    ]
    const base = { folder: 'saved-factory-0', server: 'factory', saves }
    expect(activeSave({ ...base, active: 'A' })).toMatchObject({ name: 'A', date: '2026.12.25-08.00.00' })
    expect(activeSave({ ...base, active: 'gone' }).name).toBe('B')
    expect(activeSave({ ...base, active: undefined }).name).toBe('B')
  })
})
