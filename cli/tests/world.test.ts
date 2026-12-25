import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readWorlds } from '../src/world-archive.js'
import { image, type Kubectl } from '../src/world-pod.js'
import { packScript } from '../src/world-scripts.js'
import { backupWorld, restoreWorld, type Ports } from '../src/world.js'

const settings = 'Config/WindowsServer/AstroServerSettings.ini'
const old = 'SAVE_1$2026.12.24-10.00.00.savegame'
const current = 'SAVE_1$2026.12.25-06.10.27.savegame'
const labels = { 'app.kubernetes.io/name': 'astroneer-game', 'app.kubernetes.io/instance': 'factory' }
const helper = 'factory-world-copy'
const now = () => new Date(2026, 11, 25, 15, 4, 5)
const context = 'lab'
let dir: string, home: string, storage: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'astroctl-world-'))
  home = join(dir, 'home')
  storage = join(dir, 'storage')
  mkdirSync(join(dir, 'work'))
  write(world(current), 'current world')
  write(world('Logs/Astro.log'), 'log')
  write(world(settings), ini('SAVE_1'))
  write(join(storage, 'saved-factory-0/checker/operations.sqlite3'), 'state')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ini = (name: string, password = 'secret') =>
  `[/Script/Astro.AstroServerSettings]\r\nServerPassword=${password}\r\nActiveSaveFileDescriptiveName=${name}\r\nMaxServerFramerate=30\r\n`
const world = (name: string) =>
  join(storage, 'saved-factory-0/world', name.endsWith('.savegame') ? 'SaveGames' : '', name)
function write(path: string, data: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}
const saves = () => {
  const folder = world('SaveGames')
  return existsSync(folder)
    ? Object.fromEntries(readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), 'utf8')]))
    : undefined
}
const backups = () => (existsSync(join(home, 'backup')) ? readdirSync(join(home, 'backup')).sort() : [])

/** A cluster with one server. Commands for the helper Pod run on this computer in a temporary folder. */
function lab(replicas: 0 | 1 = 0) {
  const events: string[] = []
  const state = {
    replicas,
    players: 0,
    events,
    pods: new Map<string, { phase: string; labels?: Record<string, string>; document?: any }>(),
    claimLabels: { ...labels } as Record<string, string>,
    save: { state: 'unknown', reason: 'save_could_be_automatic' } as { state: string; reason: string | null },
    active: () => /ActiveSaveFileDescriptiveName=(.*?)\r/.exec(readFileSync(world(settings), 'utf8'))?.[1],
    /** Lets a test change or break one kubectl call. */
    intercept: undefined as ((step: string, run: () => Result) => Result | undefined) | undefined,
  }
  type Result = { code: number | null; stdout: string }
  if (replicas) state.pods.set('factory-0', { phase: 'Running' })

  function answer(args: string[], input?: Buffer[], output?: string): Result {
    const [verb, ...rest] = args
      .slice(args.indexOf('astro-servers') + 1)
      .filter((a) => !a.startsWith('--request'))
    const ok = (value?: unknown) => ({ code: 0, stdout: value === undefined ? '' : JSON.stringify(value) })
    const podOf = (name: string) => {
      const { phase, labels } = state.pods.get(name)!
      const claimName = name === 'elsewhere' ? 'saved-second-0' : 'saved-factory-0'
      return {
        metadata: { name, labels },
        spec: { nodeName: 'node-1', volumes: [{ persistentVolumeClaim: { claimName } }, {}] },
        status: { phase },
      }
    }
    if (verb === 'get' && rest[0] === 'pods') return ok({ items: [...state.pods.keys()].map(podOf) })
    if (verb === 'get' && rest[0].startsWith('pods/')) {
      const name = rest[0].slice(5)
      return state.pods.has(name) ? ok(podOf(name)) : ok()
    }
    if (verb === 'get' && rest[0] === 'statefulsets.apps/factory')
      return ok({
        metadata: { name: 'factory' },
        spec: {
          replicas: state.replicas,
          selector: { matchLabels: labels },
          template: {
            spec: { containers: [{ name: 'game', volumeMounts: [{ name: 'saved', subPath: 'world' }] }] },
          },
        },
        status: { replicas: state.replicas },
      })
    if (verb === 'get' && rest[0] === 'persistentvolumeclaims/saved-factory-0')
      return ok({
        metadata: { name: 'saved-factory-0', labels: state.claimLabels },
        spec: { volumeMode: 'Filesystem' },
        status: { phase: 'Bound' },
      })
    if (verb === 'create') {
      const document = JSON.parse(Buffer.concat(input!).toString())
      if (state.pods.has(document.metadata.name)) return { code: 1, stdout: '' }
      state.pods.set(document.metadata.name, { phase: 'Running', labels: document.metadata.labels, document })
      return ok()
    }
    if (verb === 'wait') return ok()
    if (verb === 'delete') {
      state.pods.delete(rest[1])
      return ok()
    }
    if (verb === 'exec') {
      if (!state.pods.has(helper)) return { code: 1, stdout: '' }
      // The pause that waits for a running game has its own test.
      const local = (arg: string) =>
        arg
          .replace('sleep 2', 'sleep 0')
          .replace(/^\/storage/, storage.replaceAll('\\', '/'))
          .replace(/^\/work/, join(dir, 'work').replaceAll('\\', '/'))
      const [file, ...command] = rest.slice(rest.indexOf('--') + 1).map(local)
      const { status, stdout } = spawnSync(file === 'node' ? process.execPath : file, command, {
        input: input ? Buffer.concat(input) : undefined,
        maxBuffer: 1 << 26,
      })
      if (output) writeFileSync(output, stdout, { flag: 'wx', mode: 0o600 })
      return { code: status, stdout: output ? '' : stdout.toString() }
    }
    return { code: 1, stdout: '' }
  }
  const step = (args: string[]) => {
    const text = args.join(' ')
    if (text.includes('.astroctl-restore')) return text.includes('incomplete_upload') ? 'replace' : 'prepare'
    return text.includes('cat /work')
      ? 'download'
      : text.includes('head -c')
        ? 'upload'
        : text.includes('tar --anchored')
          ? 'pack'
          : args[args.indexOf('astro-servers') + 1]
  }
  const run: Kubectl = async (args, call) => {
    expect(args.slice(0, 4)).toEqual(['--context', context, '--namespace', 'astro-servers'])
    const name = step(args)
    if (name !== '--request-timeout=10s') events.push(name)
    const work = () => answer(args, call?.input, call?.output)
    return state.intercept?.(name, work) ?? work()
  }
  const id = 'checker-00000000-0000-0000-0000-000000000000'
  const api = {
    read: async (_: string, what: string) =>
      what === 'players'
        ? Array.from({ length: state.players }, (_, i) => ({ id: String(i), name: 'P', category: null }))
        : { active_save_name: state.active(), game_list: [{ name: state.active() }] },
    submit: vi.fn(async (_: string, what: string, opts: { wait?: boolean }, body?: unknown) => {
      events.push(
        what === 'actions' ? (body as { type: string }).type : what + (opts.wait ? '' : ' (no wait)'),
      )
      if (what === 'stop') {
        state.replicas = 0
        state.pods.delete('factory-0')
      }
      if (what === 'start') {
        state.replicas = 1
        state.pods.set('factory-0', { phase: 'Running' })
      }
      return { server_id: 'factory', operation_id: id, state: 'queued', reason: null }
    }),
    operation: async () => ({ server_id: 'factory', operation_id: id, ...state.save }),
  }
  const notes: string[] = []
  const ports = {
    api: vi.fn(() => api),
    note: (text: string) => notes.push(text),
    run,
    now,
    pause: async () => {},
  }
  return Object.assign(state, { api, notes, ports: ports as unknown as Ports, connect: ports.api })
}

const backup = (l: ReturnType<typeof lab>, options = {}) =>
  backupWorld(home, 'factory', { context, ...options }, l.ports)
const restore = (l: ReturnType<typeof lab>, file: string, options = {}) =>
  restoreWorld(home, 'factory', { context, file, apply: true, ...options }, l.ports)
const unusedPod = (l: ReturnType<typeof lab>) => expect([...l.pods.keys()]).not.toContain(helper)

/** An archive with an older world, as the uninstaller or a tar command makes it. */
function archive(folder = 'pvc-1_astro-servers_saved-factory-0', name = 'SAVE_1', file = old) {
  const root = mkdtempSync(join(dir, 'old-'))
  write(join(root, folder, 'world/SaveGames', file), 'older world')
  write(join(root, folder, 'world', settings), ini(name, 'other password'))
  const path = join(root, 'worlds.tar.gz')
  writeFileSync(path, execFileSync('tar', ['-cz', folder], { cwd: root }))
  return path
}

describe('backing up a world', () => {
  it('writes a private tar.gz file of a stopped server without the logs and without the API', async () => {
    const l = lab()
    const { data, text } = await backup(l)
    const file = join(home, 'backup/factory-20261225-150405.tar.gz')
    expect(data).toMatchObject({ mode: 'backup', server: 'factory', file, saved: false })
    expect(data.saves).toEqual([{ name: 'SAVE_1', date: '2026.12.25-06.10.27', size: 13 }])
    expect(text).toContain(file)
    expect(backups()).toEqual(['factory-20261225-150405.tar.gz'])
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    const names = execFileSync('tar', ['-tz'], { input: readFileSync(file), encoding: 'utf8' })
    expect(names).toContain('saved-factory-0/world/' + settings)
    expect(names).not.toMatch(/Astro\.log|operations/)
    const [found] = await readWorlds(file, 'factory')
    expect(found.saves[0].data?.toString()).toBe('current world')
    expect(l.connect).not.toHaveBeenCalled()
    unusedPod(l)
  })

  it('saves a running server first and accepts that the save could be automatic', async () => {
    const l = lab(1)
    expect((await backup(l)).data.saved).toBe(true)
    expect(l.events.indexOf('save_world')).toBeGreaterThan(-1)
    expect(l.events.indexOf('save_world')).toBeLessThan(l.events.indexOf('pack'))
    expect(l.replicas).toBe(1)
  })

  it.each([
    ['unknown', 'result_not_confirmed'],
    ['failed', 'rcon_rejected'],
  ])('writes nothing when the save is %s because of %s', async (state, reason) => {
    const l = lab(1)
    l.save = { state, reason }
    await expect(backup(l)).rejects.toThrow(reason)
    expect(l.events).not.toContain('create')
    expect(backups()).toEqual([])
    expect((await backup(l, { save: false })).data.saved).toBe(false)
  })

  it('mounts the world read-only next to the running game and grants no more than needed', async () => {
    const l = lab(1)
    let document: any
    l.intercept = (step) => {
      if (step === 'pack') document = l.pods.get(helper)!.document
      return undefined
    }
    await backup(l)
    const [container] = document.spec.containers
    expect(container.image).toBe(image)
    expect(container.volumeMounts[0]).toEqual({
      name: 'saved',
      mountPath: '/storage/saved-factory-0',
      readOnly: true,
    })
    expect(container.securityContext).toMatchObject({
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
    })
    expect(document.spec).toMatchObject({
      nodeName: 'node-1',
      restartPolicy: 'Never',
      activeDeadlineSeconds: 3600,
      automountServiceAccountToken: false,
    })
    // The labels of a game server would send player traffic to this Pod.
    expect(document.metadata.labels).toEqual({ 'app.kubernetes.io/managed-by': 'astroctl' })
  })

  it('uses the image that the installer already downloads', () => {
    expect(readFileSync('scripts/k3s/ubuntu-setup.sh', 'utf8')).toContain('\nNODE_IMAGE=' + image + '\n')
  })

  it('never replaces a file and leaves no part behind', async () => {
    const l = lab()
    const file = join(dir, 'mine.tar.gz')
    write(file, 'mine')
    await expect(backup(l, { file })).rejects.toThrow(/already exists/)
    expect(readFileSync(file, 'utf8')).toBe('mine')
    expect(l.events).toEqual([])
    l.intercept = (step, run) => {
      if (step === 'download') write(join(home, 'backup/factory-20261225-150405.tar.gz'), 'someone else')
      return run()
    }
    await expect(backup(l)).rejects.toThrow(/already exists/)
    expect(backups()).toEqual(['factory-20261225-150405.tar.gz'])
    expect(readFileSync(join(home, 'backup/factory-20261225-150405.tar.gz'), 'utf8')).toBe('someone else')
    rmSync(home, { recursive: true })
    l.intercept = undefined
    rmSync(world('SaveGames'), { recursive: true })
    await expect(backup(l)).rejects.toThrow(/no saved game/)
    expect(backups()).toEqual([])
    unusedPod(l)
  })

  it('repeats a transfer that was cut and gives up after the third time', async () => {
    const l = lab()
    let left = 2
    l.intercept = (step, run) => {
      if (step === 'download' && left-- > 0) {
        run()
        const [part] = backups()
        writeFileSync(join(home, 'backup', part), readFileSync(join(home, 'backup', part)).subarray(0, 50))
        return { code: 0, stdout: '' }
      }
      return undefined
    }
    await backup(l)
    expect(l.events.filter((e) => e === 'download')).toHaveLength(3)
    left = 3
    const file = join(home, 'backup/second.tar.gz')
    rmSync(join(home, 'backup/factory-20261225-150405.tar.gz'))
    await expect(backup(l, { file })).rejects.toThrow(/incomplete/)
    expect(backups()).toEqual([])
    unusedPod(l)
  })

  it.each([
    [
      'a claim of another owner',
      (l: ReturnType<typeof lab>) => (l.claimLabels['app.kubernetes.io/instance'] = 'second'),
    ],
    [
      'another copy',
      (l: ReturnType<typeof lab>) =>
        l.pods.set(helper, { phase: 'Running', labels: { 'app.kubernetes.io/managed-by': 'astroctl' } }),
    ],
    ['a foreign Pod of that name', (l: ReturnType<typeof lab>) => l.pods.set(helper, { phase: 'Succeeded' })],
    [
      'a server that is stopping',
      (l: ReturnType<typeof lab>) => l.pods.set('factory-0', { phase: 'Running' }),
    ],
  ])('refuses %s', async (_, change) => {
    const l = lab()
    change(l)
    const before = [...l.pods.keys()]
    await expect(backup(l)).rejects.toThrow()
    expect(l.events).not.toContain('pack')
    expect([...l.pods.keys()]).toEqual(before)
    expect(backups()).toEqual([])
  })

  it('removes the finished helper Pod of an interrupted run', async () => {
    const l = lab()
    l.pods.set(helper, { phase: 'Failed', labels: { 'app.kubernetes.io/managed-by': 'astroctl' } })
    await backup(l)
    unusedPod(l)
  })

  it.each(['create', 'wait', 'pack'])('removes the helper Pod when %s fails', async (broken) => {
    const l = lab()
    l.intercept = (step) => (step === broken ? { code: 1, stdout: '' } : undefined)
    await expect(backup(l)).rejects.toThrow()
    unusedPod(l)
    expect(backups()).toEqual([])
  })

  it('repeats the archive when the game saves in the meantime', async () => {
    // The first archive is complete before the game writes another save.
    const saving = `tar() {
      command tar "$@"
      [ -e saved ] || { : > saved; printf late > 'saved-factory-0/world/SaveGames/${old}'; }
    }`
    const file = join(dir, 'packed.tar.gz')
    const script = saving + packScript.replace('sleep 2', 'sleep 0')
    execFileSync('sh', ['-c', script, 'sh', storage, 'saved-factory-0', file])
    expect((await readWorlds(file))[0].saves.map((save) => save.file).sort()).toEqual([old, current])
  })

  it('checks the server ID and the context before kubectl', async () => {
    const l = lab()
    await expect(backupWorld(home, '../x', { context }, l.ports)).rejects.toThrow()
    await expect(backup(l, { context: '' })).rejects.toThrow()
    await expect(backup(l, { context: '--kubeconfig=x' })).rejects.toThrow()
    expect(l.events).toEqual([])
  })
})

describe('restoring a world', () => {
  it('only shows the plan without --apply', async () => {
    const l = lab(1)
    l.players = 2
    const { data, text } = await restore(l, archive(), { apply: false })
    expect(data).toMatchObject({ applied: false, active: 'SAVE_1', running: true, players: 2 })
    expect(text).toMatch(/2026\.12\.24-10\.00\.00/)
    expect(text).toContain('--apply')
    expect(l.events).toEqual([])
    expect(saves()).toEqual({ [current]: 'current world' })
  })

  it('stops the server, keeps the current world, replaces the saves and starts the server again', async () => {
    const l = lab(1)
    const { data } = await restore(l, archive())
    expect(l.events).toEqual([
      'stop',
      'create',
      'wait',
      'prepare',
      'pack',
      'download',
      'upload',
      'replace',
      'delete',
      'start',
    ])
    expect(saves()).toEqual({ [old]: 'older world' })
    expect(readFileSync(world(settings), 'utf8')).toBe(ini('SAVE_1'))
    expect(readFileSync(world('Logs/Astro.log'), 'utf8')).toBe('log')
    expect(readdirSync(join(storage, 'saved-factory-0')).sort()).toEqual(['checker', 'world'])
    const previous = join(home, 'backup/factory-before-restore-20261225-150405.tar.gz')
    expect(data).toMatchObject({ applied: true, previous })
    expect((await readWorlds(previous, 'factory'))[0].saves[0].data?.toString()).toBe('current world')
    unusedPod(l)

    // The way back is the same command with that file.
    rmSync(join(home, 'backup/factory-20261225-150405.tar.gz'), { force: true })
    const again = lab(1)
    ;(again.ports as any).now = () => new Date(2026, 11, 25, 16)
    await restore(again, previous)
    expect(saves()).toEqual({ [current]: 'current world' })
  })

  it('prints a way back that works with spaces in the path', async () => {
    home = join(dir, "it's my home")
    const { data } = await restore(lab(), archive())
    const command = String(data.next).slice(String(data.next).indexOf('astroctl restore'))
    const words = execFileSync('sh', ['-c', command.replace('astroctl', 'printf "%s\\n"')], {
      encoding: 'utf8',
    })
    expect(words.trimEnd().split('\n')).toEqual([
      'restore',
      'factory',
      '--context',
      context,
      '--file',
      data.previous,
      '--apply',
    ])
  })

  it('leaves a stopped server stopped and does not need the API', async () => {
    const l = lab()
    const { text } = await restore(l, archive())
    expect(saves()).toEqual({ [old]: 'older world' })
    expect(l.connect).not.toHaveBeenCalled()
    expect(text).toContain('astroctl start factory')
  })

  it('selects the active save of the backup and keeps every other setting', async () => {
    const file = archive(undefined, '기지', '기지$2026.12.24-10.00.00.savegame')
    for (const [before, after] of [
      [ini('SAVE_1'), ini('기지')],
      [Buffer.from('\ufeff' + ini('SAVE_1'), 'utf16le'), Buffer.from('\ufeff' + ini('기지'), 'utf16le')],
      [
        '[/Script/Astro.AstroServerSettings]\r\nServerName=A\r\n',
        '[/Script/Astro.AstroServerSettings]\r\nActiveSaveFileDescriptiveName=기지\r\nServerName=A\r\n',
      ],
    ] as const) {
      write(world(settings), before as string)
      rmSync(home, { recursive: true, force: true })
      await restore(lab(), file)
      expect(readFileSync(world(settings)).equals(Buffer.from(after as string))).toBe(true)
    }
  })

  it('changes nothing on a server that has no settings yet', async () => {
    rmSync(world(settings))
    await expect(restore(lab(), archive())).rejects.toThrow(/settings_missing.*not changed/)
    expect(saves()).toEqual({ [current]: 'current world' })
  })

  it('restores into a server without saves and says that nothing was kept', async () => {
    rmSync(world('SaveGames'), { recursive: true })
    const l = lab()
    const { data } = await restore(l, archive())
    expect(saves()).toEqual({ [old]: 'older world' })
    expect(data).toMatchObject({ previous: '', next: '' })
    expect(backups()).toEqual([])
  })

  it('takes the world of another server only on request', async () => {
    const file = archive('saved-second-0')
    await expect(restore(lab(), file)).rejects.toThrow(/--from.*second/)
    await restore(lab(), file, { from: 'second' })
    expect(saves()).toEqual({ [old]: 'older world' })
  })

  it('refuses while players are online or another Pod uses the world', async () => {
    const l = lab(1)
    l.players = 1
    await expect(restore(l, archive())).rejects.toThrow(/Players online: 1/)
    expect(l.events).toEqual([])
    const second = lab()
    second.pods.set('visitor', { phase: 'Running' }).set('elsewhere', { phase: 'Running' })
    await expect(restore(second, archive())).rejects.toThrow(/visitor$/)
    expect(saves()).toEqual({ [current]: 'current world' })
  })

  it.each(['create', 'wait', 'prepare', 'pack', 'download', 'upload'])(
    'starts the server again with the unchanged world when %s fails',
    async (broken) => {
      const l = lab(1)
      l.intercept = (step) => (step === broken ? { code: 1, stdout: '' } : undefined)
      await expect(restore(l, archive())).rejects.toThrow(/not changed.*starting again/)
      expect(saves()).toEqual({ [current]: 'current world' })
      expect(l.events).not.toContain('replace')
      expect(l.events.at(-1)).toBe('start (no wait)')
      expect(backups().filter((name) => name.endsWith('.part'))).toEqual([])
      unusedPod(l)
    },
  )

  it('does not replace the world of a server that someone started', async () => {
    const l = lab()
    l.intercept = (step, run) => {
      const result = run()
      if (step === 'upload') l.replicas = 1
      return result
    }
    await expect(restore(l, archive())).rejects.toThrow(/started in the meantime.*not changed/)
    expect(saves()).toEqual({ [current]: 'current world' })
  })

  it('undoes a replacement that fails and repeats one that was interrupted', async () => {
    const l = lab(1)
    // Damage the upload after its checksum was compared.
    l.intercept = (step, run) => {
      const result = run()
      if (step === 'upload') {
        const path = join(dir, 'work/saves'),
          data = readFileSync(path)
        data[data.length - 1] ^= 1
        writeFileSync(path, data)
      }
      return result
    }
    await expect(restore(l, archive())).rejects.toThrow(/checksum_mismatch.*not changed.*starting again/)
    expect(saves()).toEqual({ [current]: 'current world' })
    expect(readdirSync(join(storage, 'saved-factory-0')).sort()).toEqual(['checker', 'world'])

    // The node stopped between the two renames.
    const work = join(storage, 'saved-factory-0/.astroctl-restore')
    mkdirSync(join(work, 'next'), { recursive: true })
    write(join(work, 'previous', current), 'current world')
    rmSync(world('SaveGames'), { recursive: true })
    rmSync(home, { recursive: true, force: true })
    const { data } = await restore(lab(), archive())
    expect(saves()).toEqual({ [old]: 'older world' })
    expect((await readWorlds(data.previous as string, 'factory'))[0].saves[0].data?.toString()).toBe(
      'current world',
    )
  })

  it('keeps the server stopped when nobody knows whether the world was replaced', async () => {
    const l = lab(1)
    l.intercept = (step, run) => {
      if (step !== 'replace') return undefined
      run()
      return { code: 1, stdout: '' }
    }
    await expect(restore(l, archive())).rejects.toThrow(/stays stopped.*before-restore/)
    expect(l.events).not.toContain('start (no wait)')
    expect(l.replicas).toBe(0)
  })

  it('reports the way back when the game loads another save', async () => {
    const l = lab(1)
    l.active = () => 'SAVE_9'
    await expect(restore(l, archive())).rejects.toThrow(/SAVE_1.*restored.*before-restore/)
    expect(saves()).toEqual({ [old]: 'older world' })
  })

  it('cleans up and starts the server again after Ctrl+C', async () => {
    const l = lab(1)
    l.intercept = (step, run) => {
      const result = run()
      if (step === 'pack') process.emit('SIGINT')
      return result
    }
    const listeners = process.listenerCount('SIGINT')
    await expect(restore(l, archive())).rejects.toThrow(/interrupted.*not changed.*starting again/)
    expect(process.listenerCount('SIGINT')).toBe(listeners)
    expect(saves()).toEqual({ [current]: 'current world' })
    unusedPod(l)
  })
})
