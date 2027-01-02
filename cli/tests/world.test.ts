import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readWorlds } from '../src/world-archive.js'
import { setAdmin } from '../src/admin.js'
import { image, kubectl, type Kubectl } from '../src/world-pod.js'
import { commitScript, packScript, prepareScript, stageScript } from '../src/world-scripts.js'
import type { Ports } from '../src/world-server.js'
import { backupWorld, restoreWorld } from '../src/world.js'

const settings = 'Config/WindowsServer/AstroServerSettings.ini'
const old = 'SAVE_1$2026.12.24-10.00.00.savegame'
const current = 'SAVE_1$2026.12.25-06.10.27.savegame'
const labels = { 'app.kubernetes.io/name': 'astroneer-game', 'app.kubernetes.io/instance': 'factory' }
const helper = 'factory-world-copy'
const managed = (run = 'earlier') => ({
  'app.kubernetes.io/managed-by': 'astroctl',
  'astroctl.mirolab.dev/run': run,
})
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
    deleting: false,
    players: 0,
    /** API requests that fail, and how often. */
    broken: {} as Record<string, number>,
    date: '2026.12.25-07.00.00',
    events,
    pods: new Map<string, { phase: string; labels?: Record<string, string>; document?: any }>(),
    claimLabels: { ...labels } as Record<string, string>,
    save: { state: 'unknown', reason: 'save_could_be_automatic' } as { state: string; reason: string | null },
    active: () => /ActiveSaveFileDescriptiveName=(.*?)\r/.exec(readFileSync(world(settings), 'utf8'))?.[1],
    /** Runs while an operation of the API is looked up. */
    during: undefined as ((what: string) => void) | undefined,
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
      expect(rest.slice(0, 2)).toEqual(['pods', '-l'])
      const run = rest[2].split('=')[1]
      for (const [name, pod] of state.pods)
        if (pod.labels?.['astroctl.mirolab.dev/run'] === run) state.pods.delete(name)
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
    if (text.includes("finish('staged')")) return 'stage'
    if (text.includes("finish('restored')")) return 'commit'
    if (text.includes("finish('owner')")) return 'category'
    if (text.includes('.astroctl-restore')) return 'prepare'
    return text.includes('cat /work')
      ? 'download'
      : text.includes('head -c')
        ? 'upload'
        : text.includes('tar --anchored')
          ? 'pack'
          : args[args.indexOf('astro-servers') + 1]
  }
  const run: Kubectl = async (args, call) => {
    if (args.includes('configmaps/astroctl-deletion')) {
      expect(args.slice(0, 4)).toEqual(['--context', context, '--namespace', 'astro-router'])
      expect(state.pods.has(helper)).toBe(true)
      return { code: 0, stdout: state.deleting ? 'configmap/astroctl-deletion' : '' }
    }
    expect(args.slice(0, 4)).toEqual(['--context', context, '--namespace', 'astro-servers'])
    const name = step(args)
    if (name !== '--request-timeout=10s') events.push(name)
    const work = () => answer(args, call?.input, call?.output)
    const result = state.intercept?.(name, work) ?? work()
    // A signal ends kubectl, except in the steps that must not be cut.
    if (call?.signal?.aborted) throw Object.assign(Error('aborted'), { code: 'ABORT_ERR' })
    return result
  }
  const id = 'router-00000000-0000-0000-0000-000000000000'
  let last = ''
  const attempt = (what: string) => {
    if (!state.broken[what]) return
    state.broken[what]--
    throw Error('HTTP 503 ' + what)
  }
  const api = {
    read: async (_: string, what: string) => {
      attempt(what)
      return what === 'players'
        ? Array.from({ length: state.players }, (_, i) => ({ id: String(i), name: 'P', category: null }))
        : { active_save_name: state.active(), game_list: [{ name: state.active(), date: state.date }] }
    },
    submit: vi.fn(async (_: string, what: string, _opts: object, body?: unknown) => {
      last = what === 'actions' ? (body as { type: string }).type : what
      events.push(last)
      attempt(what)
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
    operation: async () => {
      attempt('operation')
      state.during?.(last)
      const result = last === 'save_world' ? state.save : { state: 'succeeded', reason: null }
      return { server_id: 'factory', operation_id: id, ...result }
    },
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
    expect(Object.keys(document.metadata.labels)).toEqual(Object.keys(managed()))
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
    await expect(backup(l, { file })).rejects.toThrow(/failed three times/)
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
      (l: ReturnType<typeof lab>) => l.pods.set(helper, { phase: 'Running', labels: managed() }),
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
    l.pods.set(helper, { phase: 'Failed', labels: managed() })
    await backup(l)
    unusedPod(l)
  })

  it.each(['create', 'wait', 'pack'])(
    'removes the helper Pod when the answer to %s is lost',
    async (broken) => {
      const l = lab()
      l.intercept = (step, run) => {
        if (step !== broken) return undefined
        run()
        return { code: 1, stdout: '' }
      }
      await expect(backup(l)).rejects.toThrow()
      unusedPod(l)
      expect(backups()).toEqual([])
    },
  )

  it('never removes the helper Pod of another run', async () => {
    const l = lab()
    l.intercept = (step) => {
      if (step !== 'pack') return undefined
      l.pods.set(helper, { phase: 'Running', labels: managed('other') })
      return { code: 1, stdout: '' }
    }
    await expect(backup(l)).rejects.toThrow()
    expect(l.pods.has(helper)).toBe(true)
  })

  it.each(['backup', 'restore', 'admin'] as const)(
    'waits for a delayed create and preserves a replacement helper during %s cleanup',
    async (command) => {
      const l = lab()
      const run = l.ports.run!
      const replacement = { phase: 'Running', labels: managed('other') }
      l.ports.run = async (args, call) => {
        if (args.includes('create')) {
          expect(call?.signal).toBeUndefined()
          process.emit('SIGINT', 'SIGINT')
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
        const result = await run(args, call)
        if (args.includes('delete') && !l.pods.has(helper)) {
          // The deletion reached the cluster, but its answer was lost.
          l.pods.set(helper, replacement)
          return { code: null, stdout: '' }
        }
        return result
      }
      const commands = {
        backup: () => backup(l),
        restore: () => restore(l, archive()),
        admin: () => setAdmin('factory', '76561198000000001', { context, apply: true }, l.ports),
      }
      await expect(commands[command]()).rejects.toThrow(/The command was interrupted/)
      expect(l.events).toEqual(['create', 'delete', 'delete'])
      expect(l.pods.get(helper)).toBe(replacement)
      expect(saves()).toEqual({ [current]: 'current world' })
      expect(readFileSync(world(settings), 'utf8')).toBe(ini('SAVE_1'))
      expect(backups()).toEqual([])
    },
  )

  it.each([true, false])('warns once if cleanup still fails (interrupted=%s)', async (interrupted) => {
    const l = lab()
    let attempts = 0
    l.intercept = (step) => {
      if (step !== 'delete') return undefined
      attempts++
      if (interrupted && attempts === 1) process.emit('SIGINT', 'SIGINT')
      throw Error('connection lost')
    }
    await backup(l)
    expect(attempts).toBe(interrupted ? 2 : 1)
    expect(l.notes.filter((note) => note.includes('could not be removed'))).toHaveLength(1)
    expect(backups()).toHaveLength(1)
  })

  it('names --no-save when the game does not answer, and the reason when the archive fails', async () => {
    const l = lab(1)
    l.broken = { actions: 1 }
    await expect(backup(l)).rejects.toThrow(/HTTP 503.*--no-save/)
    rmSync(join(storage, 'saved-factory-0/world'), { recursive: true })
    await expect(backup(lab())).rejects.toThrow(/no world/)
    // The first line has the cause.
    const full = lab()
    full.intercept = (step) =>
      step === 'pack'
        ? { code: 1, stdout: '\ngzip: stdout: No space left on device\ntar: exiting now\n' }
        : undefined
    await expect(backup(full)).rejects.toThrow(/No space left on device/)
  })

  it('does not count an empty file as a saved game', async () => {
    write(world(current), '')
    await expect(backup(lab())).rejects.toThrow(/no saved game/)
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
    const { data, text } = await restore(l, archive())
    expect(l.events).toEqual([
      'stop',
      'create',
      'wait',
      'prepare',
      'pack',
      'download',
      'upload',
      'stage',
      'commit',
      'delete',
      'start',
    ])
    expect(saves()).toEqual({ [old]: 'older world' })
    expect(readFileSync(world(settings), 'utf8')).toBe(ini('SAVE_1'))
    expect(readFileSync(world('Logs/Astro.log'), 'utf8')).toBe('log')
    expect(readdirSync(join(storage, 'saved-factory-0')).sort()).toEqual(['checker', 'world'])
    const previous = join(home, 'backup/factory-before-restore-20261225-150405.tar.gz')
    expect(data).toMatchObject({ applied: true, previous })
    expect(text).toMatch(/SAVE_1 of 2026\.12\.25-07\.00\.00 as its active save/)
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

  it('takes the settings of the backup only on request, with a way back', async () => {
    const l = lab()
    const file = archive()
    expect((await restore(l, file, { apply: false, withSettings: true })).text).toContain(
      'its password and admins',
    )
    const result = await restore(l, file, { withSettings: true })
    expect(readFileSync(world(settings), 'utf8')).toBe(ini('SAVE_1', 'other password'))
    expect(result.data.next).toMatch(/ --with-settings --apply/)
    const previous = join(dir, 'previous.tar.gz')
    renameSync(result.data.previous!, previous)
    await restore(l, previous, { withSettings: true })
    expect(readFileSync(world(settings), 'utf8')).toBe(ini('SAVE_1'))
    expect(saves()).toEqual({ [current]: 'current world' })
  })

  it('names a way back when only the settings differ', async () => {
    const l = lab()
    const file = archive()
    const first = await restore(l, file)
    renameSync(first.data.previous!, join(dir, 'first.tar.gz'))
    const second = await restore(l, file, { withSettings: true })
    expect(second.data).toMatchObject({ withSettings: true })
    expect(second.data.next).toContain(second.data.previous)
  })

  it.each([undefined, ''])('needs settings in the backup when they are requested: %j', async (empty) => {
    const root = mkdtempSync(join(dir, 'old-'))
    write(join(root, 'saved-factory-0/world/SaveGames', old), 'older world')
    if (empty !== undefined) write(join(root, 'saved-factory-0/world', settings), empty)
    writeFileSync(join(root, 'w.tar.gz'), execFileSync('tar', ['-cz', 'saved-factory-0'], { cwd: root }))
    await expect(restore(lab(), join(root, 'w.tar.gz'), { withSettings: true })).rejects.toThrow(
      /no settings/,
    )
    expect(backups()).toEqual([])
  })

  it('starts a line of the settings only where the game does', async () => {
    const text =
      'PlayerProperties=(PlayerFirstJoinName="\u2028ActiveSaveFileDescriptiveName=x",PlayerCategory=Blacklisted)\r\n'
    const encode = (value: string) => Buffer.from('\ufeff' + value, 'utf16le')
    write(world(settings), encode(text + ini('OTHER')))
    await restore(lab(), archive())
    expect(readFileSync(world(settings))).toEqual(encode(text + ini('SAVE_1')))
    // The same goes for the settings in an archive.
    const root = mkdtempSync(join(dir, 'old-'))
    write(join(root, 'saved-factory-0/world/SaveGames', old), 'older world')
    write(join(root, 'saved-factory-0/world/SaveGames/x$2026.12.26-00.00.00.savegame'), 'another world')
    write(join(root, 'saved-factory-0/world', settings), encode(text + ini('SAVE_1')))
    writeFileSync(join(root, 'w.tar.gz'), execFileSync('tar', ['-cz', 'saved-factory-0'], { cwd: root }))
    expect((await restore(lab(), join(root, 'w.tar.gz'), { apply: false })).data.active).toBe('SAVE_1')
  })

  it('changes nothing on a server that has no settings yet', async () => {
    rmSync(world(settings))
    await expect(restore(lab(), archive())).rejects.toThrow(/settings_missing.*not changed/)
    expect(saves()).toEqual({ [current]: 'current world' })
  })

  it('restores into a server without saves and still keeps what was in the folder', async () => {
    rmSync(world(current))
    write(join(world('SaveGames'), 'SAVE_1.bak'), 'unknown file')
    const { data } = await restore(lab(), archive())
    expect(saves()).toEqual({ [old]: 'older world' })
    expect(data.next).toBe('')
    const names = execFileSync('tar', ['-tz'], {
      input: readFileSync(data.previous as string),
      encoding: 'utf8',
    })
    expect(names).toContain('SAVE_1.bak')
  })

  it('needs a stop first when the game does not say who is online', async () => {
    const l = lab(1)
    l.broken = { players: 2 }
    const { data, text } = await restore(l, archive(), { apply: false })
    expect(data.players).toBeNull()
    expect(text).toMatch(/HTTP 503.*astroctl stop factory/)
    await expect(restore(l, archive())).rejects.toThrow(/astroctl stop factory/)
    expect(l.events).toEqual([])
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

  it.each(['create', 'wait', 'prepare', 'pack', 'download', 'upload', 'stage'])(
    'starts the server again with the unchanged world when %s fails',
    async (broken) => {
      const l = lab(1)
      l.intercept = (step) => (step === broken ? { code: 1, stdout: '' } : undefined)
      await expect(restore(l, archive())).rejects.toThrow(/not changed.*starting again/)
      expect(saves()).toEqual({ [current]: 'current world' })
      expect(l.events).not.toContain('commit')
      expect(l.events.at(-1)).toBe('start')
      expect(backups().filter((name) => name.endsWith('.part'))).toEqual([])
      unusedPod(l)
    },
  )

  it('does not replace the world of a server that someone started', async () => {
    const l = lab()
    l.intercept = (step, run) => {
      const result = run()
      if (step === 'stage') l.replicas = 1
      return result
    }
    await expect(restore(l, archive())).rejects.toThrow(/started in the meantime.*not changed/)
    expect(saves()).toEqual({ [current]: 'current world' })
  })

  it('reports a server that was started during the replacement', async () => {
    const l = lab()
    l.intercept = (step, run) => {
      const result = run()
      if (step === 'commit') {
        l.replicas = 1
        l.pods.set('factory-0', { phase: 'Running' })
      }
      return result
    }
    await expect(restore(l, archive())).rejects.toThrow(
      /started during.*are restored.*is running.*before-restore/,
    )
  })

  it('refuses a damaged upload and repeats a replacement that was interrupted', async () => {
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

  it('has one complete world after a kill before any file operation', () => {
    const root = join(storage, 'saved-factory-0')
    const upload = join(dir, 'work/saves')
    const head = JSON.stringify({
      active: 'NEW',
      saves: [{ file: old, size: 5, sha256: createHash('sha256').update('older').digest('hex') }],
    })
    writeFileSync(upload, head + 'older')
    write(world(settings), ini('OLD'))
    cpSync(root, join(dir, 'untouched'), { recursive: true })
    const killed = (count: number) => `{
      const fs = require('node:fs')
      let left = ${count}
      for (const name of ['mkdirSync', 'openSync', 'writeFileSync', 'closeSync', 'chownSync', 'renameSync', 'rmSync']) {
        const call = fs[name]
        fs[name] = (...args) => (left-- > 0 ? call(...args) : process.kill(process.pid, 'SIGKILL'))
      }
    }`
    const node = (script: string, ...args: string[]) =>
      spawnSync(process.execPath, ['-e', script, root, ...args], { encoding: 'utf8' })
    const seen = new Set<string>()
    for (const [script, before] of [
      [stageScript, ''],
      [commitScript, stageScript],
    ])
      for (let count = 0; ; count++) {
        rmSync(root, { recursive: true })
        cpSync(join(dir, 'untouched'), root, { recursive: true })
        if (before) expect(node(before, upload, String(head.length)).stdout).toContain('"staged"')
        const { stdout } = node(killed(count) + script, upload, String(head.length))
        expect(node(prepareScript).status).toBe(0)
        const found = JSON.stringify(saves())
        expect([{ [current]: 'current world' }, { [old]: 'older' }].map((x) => JSON.stringify(x))).toContain(
          found,
        )
        expect(readdirSync(root).sort()).toEqual(['checker', 'world'])
        if (!before) expect(found).toContain('current world')
        expect(readFileSync(world(settings), 'utf8')).toMatch(
          found.includes('older') ? /=(OLD|NEW)\r/ : /=OLD\r/,
        )
        seen.add(found)
        if (stdout) break
      }
    expect(seen.size).toBe(2)
  }, 30_000)

  it.each([false, true])(
    'can be repeated when nobody knows whether the world was replaced: settings %s',
    async (withSettings) => {
      const l = lab(1)
      l.intercept = (step, run) => {
        if (step !== 'commit') return undefined
        run()
        return { code: 1, stdout: '' }
      }
      const file = archive()
      await expect(restore(l, file, { withSettings })).rejects.toThrow(
        /Keep the server stopped.*before-restore/,
      )
      expect(l.events).not.toContain('start')
      expect(l.replicas).toBe(0)

      // The second run must not call the restored world the one before the restore.
      const [first] = backups()
      l.intercept = undefined
      ;(l.ports as { now: () => Date }).now = () => new Date(2026, 11, 25, 16)
      const { data } = await restore(l, file, { withSettings })
      expect(data).toMatchObject({ applied: true, next: '' })
      expect(l.notes.join()).toMatch(/already has these saved games/)
      expect(backups()).toEqual([first, 'factory-before-restore-20261225-160000.tar.gz'])
    },
  )

  it('reports the way back when the game loads another save', async () => {
    const l = lab(1)
    l.active = () => 'SAVE_9'
    await expect(restore(l, archive())).rejects.toThrow(/SAVE_1.*restored.*is running.*before-restore/)
    expect(saves()).toEqual({ [old]: 'older world' })
  })

  it('says that the server is running when it refused to stop', async () => {
    const l = lab(1)
    l.broken = { stop: 99, start: 99 }
    await expect(restore(l, archive())).rejects.toThrow(
      /HTTP 503 stop.*not changed\. factory is running\. Check the server with astroctl cluster status --context lab$/,
    )
    expect(l.replicas).toBe(1)
  })

  it('finds out about a stop whose answer got lost', async () => {
    const l = lab(1)
    const submit = l.api.submit.getMockImplementation()!
    let lost = 1
    l.api.submit.mockImplementation(async (...args) => {
      const receipt = await submit(...args)
      if (args[1] === 'stop' && lost--) throw Error('connection lost')
      return receipt
    })
    expect((await restore(l, archive())).data.applied).toBe(true)
    const keys = l.api.submit.mock.calls
      .filter((call) => call[1] === 'stop')
      .map((call) => (call[2] as { key: string }).key)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
  })

  /** An answer of the router, as the API client reports it. */
  const refused = (status: number) => Error(`HTTP ${status}`, { cause: { status } })

  it('waits for a stop that was accepted although every answer got lost', async () => {
    const l = lab(1)
    const submit = l.api.submit.getMockImplementation()!
    let left = 40
    l.api.submit.mockImplementation(async (...args) => {
      if (args[1] === 'start' && left--) throw refused(409)
      const receipt = await submit(...args)
      if (args[1] === 'stop') throw Error('connection lost')
      return receipt
    })
    await expect(restore(l, archive())).rejects.toThrow(/connection lost.*not changed.*is starting again/)
    expect(l.replicas).toBe(1)
    expect(l.notes.filter((note) => /Waiting until factory/.test(note))).toHaveLength(1)
  })

  it('sends no start after a stop that was refused', async () => {
    const l = lab(1)
    l.api.submit.mockImplementation(async (...args) => {
      l.events.push(args[1])
      throw refused(403)
    })
    await expect(restore(l, archive())).rejects.toThrow(/HTTP 403.*not changed.*factory is running/)
    expect(l.events).not.toContain('start')
  })

  it('does not wait for a server that has stopped already', async () => {
    const l = lab(1)
    l.intercept = (step) => (step === 'pack' ? { code: 1, stdout: 'broken' } : undefined)
    await expect(restore(l, archive())).rejects.toThrow(/not changed.*is starting again/)
    expect(l.notes.join()).not.toMatch(/Waiting until/)
  })

  it('sends no further stop after Ctrl+C', async () => {
    const l = lab(1)
    l.broken = { stop: 1 }
    let first = true
    l.ports.pause = async () => {
      if (first) process.emit('SIGINT', 'SIGINT')
      first = false
    }
    await expect(restore(l, archive())).rejects.toThrow(/interrupted.*not changed/)
    expect(l.events.filter((event) => event === 'stop')).toHaveLength(1)
    expect(l.replicas).toBe(1)
  })

  it.each(['commit', 'delete', 'start'])(
    'starts the server after Ctrl+C during the step %s',
    async (when) => {
      const l = lab(1)
      let pressed = false
      const press = () => {
        if (!pressed) process.emit('SIGINT', 'SIGINT')
        pressed = true
      }
      if (when === 'start') {
        l.broken = { start: 1 }
        l.ports.pause = async () => {
          if (l.events.at(-1) === 'start') press()
        }
      } else
        l.intercept = (step, run) => {
          const result = run()
          if (step === when && l.events.includes('commit')) press()
          return result
        }
      await expect(restore(l, archive())).rejects.toThrow(/interrupted.*are restored.*is starting again/)
      expect(pressed).toBe(true)
      expect(l.replicas).toBe(1)
    },
  )

  it('says that it goes on while the API does not answer', async () => {
    const l = lab(1)
    l.broken = { start: 99 }
    l.intercept = (step) => (step === 'pack' ? { code: 1, stdout: 'broken' } : undefined)
    await expect(restore(l, archive())).rejects.toThrow(/not changed.*factory is stopped/)
    expect(l.notes.filter((note) => /Trying to start factory again/.test(note))).toHaveLength(1)
  })

  it('does not call a server running that failed to start', async () => {
    const l = lab(1)
    const operation = l.api.operation
    l.api.operation = async () => {
      const result = await operation()
      return l.events.at(-1) === 'start' ? { ...result, state: 'failed', reason: 'startup_timeout' } : result
    }
    await expect(restore(l, archive())).rejects.toThrow(
      /did not start \(startup_timeout\)\. The saved games are restored\. Check the server.*before-restore/,
    )
  })

  it('cleans up when the terminal closes and sends several signals', async () => {
    const l = lab(1)
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw Error('exit')
    })
    l.intercept = (step) => {
      if (step !== 'pack') return undefined
      for (const name of ['SIGHUP', 'SIGHUP', 'SIGTERM'] as const) process.emit(name, name)
      return { code: null, stdout: '' }
    }
    await expect(restore(l, archive())).rejects.toThrow(/interrupted.*not changed.*starting again/)
    expect(exit).not.toHaveBeenCalled()
    exit.mockRestore()
    unusedPod(l)
    expect(l.replicas).toBe(1)
  })

  it('starts the server when only the look after the replacement fails', async () => {
    const l = lab(1)
    let replaced = false
    l.intercept = (step) => {
      if (step === 'commit') replaced = true
      else if (step === 'get' && replaced) {
        replaced = false
        return { code: 1, stdout: '' }
      }
      return undefined
    }
    expect((await restore(l, archive())).data.applied).toBe(true)
    expect(l.replicas).toBe(1)
  })

  it('says that the server is stopped when it does not start again', async () => {
    const before = lab(1)
    before.broken = { start: 999 }
    before.intercept = (step) => (step === 'pack' ? { code: 1, stdout: '' } : undefined)
    await expect(restore(before, archive())).rejects.toThrow(
      /not changed\. factory is stopped\. Start it with/,
    )
    const after = lab(1)
    after.broken = { start: 999 }
    await expect(restore(after, archive())).rejects.toThrow(
      /HTTP 503.*are restored\. factory is stopped\. Start it with/,
    )
    expect(saves()).toEqual({ [old]: 'older world' })
  })

  it('goes on after short failures of the API', async () => {
    const l = lab(1)
    l.broken = { operation: 3, start: 2, saves: 2 }
    expect((await restore(l, archive())).data.applied).toBe(true)
    expect(l.replicas).toBe(1)
  })

  it.each(['stop', 'start'])('says what happens to the server after Ctrl+C during the %s', async (when) => {
    const l = lab(1)
    l.during = (what) => {
      if (what !== when) return
      l.during = undefined
      l.broken = { operation: 1 }
      process.emit('SIGINT', 'SIGINT')
    }
    const text =
      when === 'stop'
        ? /interrupted.*not changed.*starting again/
        : /interrupted.*are restored.*is starting again/
    // The lookup that was running fails, so that the next one sees the signal.
    const operation = l.api.operation
    l.api.operation = async () => {
      const result = await operation()
      return l.broken.operation ? { ...result, state: 'running', reason: null } : result
    }
    await expect(restore(l, archive())).rejects.toThrow(text)
    expect(l.replicas).toBe(1)
  })

  // A signal can end kubectl right after its start, before it has a process group of its own.
  const steps = [
    ['the first look for a stopped server', 'stop', '--request-timeout=10s', 1],
    ['the look for an older helper Pod', 'stop', '--request-timeout=10s', 4],
    ['the start of the helper Pod', 'stop', 'create', 1],
    ['the last look before the change', 'wait', '--request-timeout=10s', 1],
  ] as const
  it.each(steps)('names Ctrl+C that also ends kubectl during %s', async (_, after, during, nth) => {
    const admin = (l: ReturnType<typeof lab>) =>
      setAdmin('factory', '76561198000000001', { context, apply: true }, l.ports)
    for (const command of [(l: ReturnType<typeof lab>) => restore(l, archive()), admin]) {
      const l = lab(1)
      let left: number = nth
      l.intercept = (step) => {
        if (step !== during || !l.events.includes(after) || --left) return undefined
        process.emit('SIGINT', 'SIGINT')
        return { code: null, stdout: '' }
      }
      await expect(command(l)).rejects.toThrow(/^The command was interrupted.*not changed.*starting again/)
      expect(l.replicas).toBe(1)
      unusedPod(l)
    }
  })

  it('refuses writes when deletion has fenced the cluster, including after staging', async () => {
    const l = lab()
    l.deleting = true
    await expect(setAdmin('factory', '76561198000000001', { context, apply: true }, l.ports)).rejects.toThrow(
      /astroctl-deletion/,
    )
    l.deleting = false
    l.intercept = (step) => {
      if (step === 'pack') l.deleting = true
      return undefined
    }
    await expect(restore(l, archive())).rejects.toThrow(/astroctl-deletion/)
    expect(saves()).toEqual({ [current]: 'current world' })
    unusedPod(l)
  })

  it('cleans up and starts the server again after Ctrl+C', async () => {
    const l = lab(1)
    l.intercept = (step, run) => {
      const result = run()
      if (step === 'pack') {
        process.emit('SIGINT', 'SIGINT')
        return { code: null, stdout: '' }
      }
      return result
    }
    const listeners = process.listenerCount('SIGINT')
    await expect(restore(l, archive())).rejects.toThrow(/interrupted.*not changed.*starting again/)
    expect(process.listenerCount('SIGINT')).toBe(listeners)
    expect(saves()).toEqual({ [current]: 'current world' })
    unusedPod(l)
  })
})

describe('making a player an admin', () => {
  const steam = '76561198000000001'
  const id = '18285086660854428731'
  const url = 'https://steamcommunity.com/profiles/' + steam
  const entry = (category: string, player = id, name = '', recent = name) =>
    `PlayerProperties=(PlayerFirstJoinName="${name}",PlayerCategory=${category},PlayerGuid="${player}",PlayerRecentJoinName="${recent}")`
  const admin = (l: ReturnType<typeof lab>, options = {}, profile = url) =>
    setAdmin('factory', profile, { context, apply: true, ...options }, l.ports)
  const now = () => readFileSync(world(settings), 'utf8')
  const withPlayers = (...lines: string[]) => ini('SAVE_1') + lines.map((line) => line + '\r\n').join('')

  it('only shows the plan without --apply', async () => {
    const l = lab(1)
    const { data, text } = await admin(l, { apply: false })
    expect(data).toMatchObject({ steam_id: steam, player_id: id, running: true, players: 0, applied: false })
    expect(text).toMatch(/76561198000000001 becomes an admin of factory.*\n.*stopped and started again/)
    expect(l.events).not.toContain('create')
    expect(l.events).not.toContain('stop')
    expect(now()).toBe(ini('SAVE_1'))
  })

  it('stops the server, adds one entry, keeps every other byte and starts the server', async () => {
    const l = lab(1)
    const { data, text } = await admin(l)
    expect(data).toMatchObject({ applied: true })
    expect(text).toMatch(/is an admin of factory from the next join on.*\nfactory is running/)
    expect(now().replace(entry('Admin') + '\r\n', '')).toBe(ini('SAVE_1'))
    const order = l.events.filter((event) =>
      ['stop', 'create', 'category', 'delete', 'start'].includes(event),
    )
    expect(order).toEqual(['stop', 'create', 'category', 'delete', 'start'])
    expect(l.replicas).toBe(1)
    unusedPod(l)
    expect(readdirSync(join(storage, 'saved-factory-0')).sort()).toEqual(['checker', 'world'])
  })

  it('leaves a stopped server stopped and does not need the API', async () => {
    const l = lab()
    expect((await admin(l, {}, steam)).text).toMatch(/astroctl start factory/)
    expect(l.connect).not.toHaveBeenCalled()
    expect(l.replicas).toBe(0)
  })

  it('changes the category of a known player only and can be repeated and taken back', async () => {
    const other = entry('Whitelisted', '447752407934587527', 'Other')
    write(world(settings), withPlayers(other, entry('Pending', id, '나')))
    await admin(lab())
    expect(now()).toBe(withPlayers(other, entry('Admin', id, '나')))
    await admin(lab())
    expect(now()).toBe(withPlayers(other, entry('Admin', id, '나')))
    const { text } = await admin(lab(), { remove: true })
    expect(text).toMatch(/is no admin of factory any more/)
    expect(now()).toBe(withPlayers(other, entry('Unlisted', id, '나')))
  })

  it('writes nothing when it takes the rights of an unknown player', async () => {
    await admin(lab(), { remove: true })
    expect(now()).toBe(ini('SAVE_1'))
  })

  it.each(['Blacklisted', 'Whitelisted', 'Pending'])(
    'takes admin rights only and leaves %s',
    async (category) => {
      write(world(settings), withPlayers(entry(category)))
      await admin(lab(), { remove: true })
      expect(now()).toBe(withPlayers(entry(category)))
    },
  )

  it('is not misled by the name of a player', async () => {
    const trick = `PlayerCategory=Owner,PlayerGuid=\\"${id}\\",(x)`
    const other = entry('Whitelisted', '447752407934587527', trick)
    write(world(settings), withPlayers(other, entry('Pending', id, trick)))
    await admin(lab())
    expect(now()).toBe(withPlayers(other, entry('Admin', id, trick)))
  })

  it('keeps an owner', async () => {
    write(world(settings), withPlayers(entry('Owner')))
    const { text } = await admin(lab())
    expect(text).toMatch(/is the owner of factory/)
    await expect(admin(lab(), { remove: true })).rejects.toThrow(/is the owner of factory.*not changed/)
    expect(now()).toBe(withPlayers(entry('Owner')))
  })

  it.each(['fffe', 'feff'])('keeps the encoding of a UTF-16 file with the mark %s', async (mark) => {
    const encode = (text: string) => {
      const data = Buffer.from('\ufeff' + text, 'utf16le')
      return mark === 'feff' ? data.swap16() : data
    }
    write(world(settings), encode(withPlayers(entry('Pending', id, '나'))))
    await admin(lab())
    expect(readFileSync(world(settings))).toEqual(encode(withPlayers(entry('Admin', id, '나'))))
  })

  it('refuses while players are online, when nobody knows, and for a wrong profile', async () => {
    const busy = lab(1)
    busy.players = 2
    await expect(admin(busy)).rejects.toThrow(/Players online: 2/)
    const silent = lab(1)
    silent.broken = { players: 1 }
    await expect(admin(silent)).rejects.toThrow(/Could not check who is online/)
    const wrong = lab(1)
    await expect(admin(wrong, {}, '나')).rejects.toThrow(/17-digit number/)
    for (const l of [busy, silent, wrong]) {
      expect(l.events).not.toContain('stop')
      expect(l.events).not.toContain('create')
    }
    expect(now()).toBe(ini('SAVE_1'))
  })

  it('starts the server again and tells what is known about the settings after a failure', async () => {
    const missing = lab(1)
    rmSync(world(settings))
    await expect(admin(missing)).rejects.toThrow(/settings_missing.*not changed.*is starting again/)
    write(world(settings), ini('SAVE_1'))
    const lost = lab(1)
    lost.intercept = (step) => (step === 'category' ? { code: 1, stdout: '' } : undefined)
    await expect(admin(lost)).rejects.toThrow(/not known whether.*same command again.*is starting again/)
    expect(lost.events.filter((event) => event === 'category')).toHaveLength(3)
    const pressed = lab(1)
    pressed.intercept = (step, run) => {
      if (step === 'category') process.emit('SIGINT', 'SIGINT')
      return run()
    }
    await expect(admin(pressed)).rejects.toThrow(/interrupted.*not known whether.*is starting again/)
    for (const l of [missing, lost, pressed]) {
      expect(l.replicas).toBe(1)
      unusedPod(l)
    }
  })

  it('repeats a change whose answer got lost', async () => {
    const l = lab()
    let lost = true
    l.intercept = (step, run) => {
      if (step !== 'category' || !lost) return undefined
      lost = false
      run()
      return { code: 1, stdout: '' }
    }
    await admin(l)
    expect(now().split(id)).toHaveLength(2)
  })

  it('does not call the settings unchanged after a lost answer', async () => {
    const lose = (l: ReturnType<typeof lab>, second?: string) => {
      let run = 0
      l.intercept = (step, work) => {
        if (step !== 'category') return undefined
        if (run++) return second ? { code: 3, stdout: second } : undefined
        work()
        return { code: 1, stdout: '' }
      }
    }
    const l = lab(1)
    lose(l)
    l.broken = { start: 99 }
    await expect(admin(l)).rejects.toThrow(/HTTP 503.*already have this.*factory is stopped/)
    write(world(settings), ini('SAVE_1'))
    const failing = lab(1)
    lose(failing, '{"state":"unchanged","reason":"ENOENT"}')
    await expect(admin(failing)).rejects.toThrow(
      /Could not change.*ENOENT.*not known whether.*is starting again/,
    )
  })

  it('warns when someone starts the server during the change', async () => {
    const l = lab()
    l.intercept = (step, run) => {
      const result = run()
      if (step === 'category') l.replicas = 1
      return result
    }
    await expect(admin(l)).rejects.toThrow(/started during the change.*Stop it and run the command again/)
  })

  it('does not write while someone starts the server', async () => {
    const l = lab()
    l.intercept = (step) => {
      if (step === 'create') l.replicas = 1
      return undefined
    }
    await expect(admin(l)).rejects.toThrow(/was started in the meantime.*not changed/)
    expect(l.events).not.toContain('category')
  })

  it.skipIf(process.platform === 'win32')('keeps the mode of the settings', async () => {
    chmodSync(world(settings), 0o640)
    await admin(lab())
    expect(statSync(world(settings)).mode & 0o777).toBe(0o640)
  })
})

// Windows cannot run a script under the name of a program.
describe.skipIf(process.platform === 'win32')('running kubectl', () => {
  const path = process.env.PATH
  afterEach(() => {
    process.env.PATH = path
  })
  function program(script: string) {
    const bin = join(dir, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'kubectl'), '#!/bin/sh\n' + script)
    chmodSync(join(bin, 'kubectl'), 0o755)
    process.env.PATH = bin + ':' + path
  }

  it('passes input and returns the output and the exit code', async () => {
    program('cat; echo " $1"; exit 3')
    expect(await kubectl(['get'], { input: [Buffer.from('a'), Buffer.from('b')] })).toEqual({
      code: 3,
      stdout: 'ab get\n',
    })
  })

  // Signal both processes explicitly to reproduce Ctrl+C before kubectl leaves
  // the terminal's process group. Keep the test runner out of that group.
  it.each(['earlier', 'current'])('handles Ctrl+C deleting the %s helper Pod', (which) => {
    program(`
      case "$5" in
        --request-timeout=10s)
          if [ "$OLD" = yes ]; then
            echo '${JSON.stringify({ metadata: { name: helper, labels: managed() }, spec: {}, status: { phase: 'Failed' } })}'
          fi ;;
        create) cat > "$WORK/pod" ;;
        wait) exit 0 ;;
        delete)
          echo "$8" >> "$WORK/deletes"
          if [ ! -e "$WORK/interrupted" ]; then
            kill -INT "$PPID"
            for i in $(seq 100); do
              [ -e "$WORK/interrupted" ] && break
              sleep 0.01
            done
            kill -INT "$$"
          fi ;;
        *) exit 1 ;;
      esac`)
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { writeFileSync } from 'node:fs'
      import { cluster, kubectl } from './dist/world-pod.js'
      import { guard } from './dist/world-server.js'
      const life = guard('lab', note => {
        writeFileSync(process.env.WORK + '/interrupted', note)
        console.log(note)
      })
      try {
        const pod = await cluster('lab', kubectl).open('factory', false, undefined, life)
        await pod.close()
      } catch (error) {
        console.log(error.message)
      } finally {
        life.end()
      }
    `,
      ],
      {
        encoding: 'utf8',
        timeout: 5000,
        env: { ...process.env, ASTROCTL_LANG: 'en', WORK: dir, OLD: which === 'earlier' ? 'yes' : 'no' },
      },
    )
    expect(child.status, child.stderr).toBe(0)
    expect(child.stdout).toContain('Interrupted. Cleaning up.')
    const selectors = readFileSync(join(dir, 'deletes'), 'utf8').trim().split('\n')
    const pod = join(dir, 'pod')
    if (which === 'earlier') {
      expect(child.stdout).toContain('The command was interrupted.')
      expect(selectors).toEqual(['astroctl.mirolab.dev/run=earlier'])
      expect(existsSync(pod)).toBe(false)
    } else {
      const run = JSON.parse(readFileSync(pod, 'utf8')).metadata.labels['astroctl.mirolab.dev/run']
      expect(selectors).toEqual(Array(2).fill('astroctl.mirolab.dev/run=' + run))
      expect(child.stdout).not.toContain('could not be removed')
    }
  })

  it('writes the output to a new private file only', async () => {
    program('printf data')
    const output = join(dir, 'output')
    await kubectl([], { output })
    expect(readFileSync(output, 'utf8')).toBe('data')
    expect(statSync(output).mode & 0o777).toBe(0o600)
    await expect(kubectl([], { output })).rejects.toThrow(/EEXIST/)
  })

  it('survives a program that ends before it has read everything', async () => {
    program('exit 1')
    expect((await kubectl([], { input: [Buffer.alloc(20_000_000)] })).code).toBe(1)
  })

  it('leaves the process group of the terminal and ends on a signal or at the time limit', async () => {
    program('ps -o pgid= -p $$')
    const own = execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim()
    expect((await kubectl([])).stdout.trim()).not.toBe(own)
    program('exec sleep 20')
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 100)
    await expect(kubectl([], { signal: abort.signal })).rejects.toThrow()
    expect((await kubectl([], { timeout: 100 })).code).toBeNull()
  })

  it('names a missing kubectl', async () => {
    process.env.PATH = dir
    await expect(kubectl([])).rejects.toThrow(/kubectl was not found/)
  })
})
