import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { lock, router } from './delete-kube.js'
import { messages } from './messages/index.js'
import { readWorlds, type Save } from './world-archive.js'
import {
  categoryScript,
  commitScript,
  packScript,
  prepareScript,
  receiveScript,
  stageScript,
} from './world-scripts.js'

type Call = { input?: Buffer[]; output?: string; timeout?: number; signal?: AbortSignal }
export type Kubectl = (args: string[], call?: Call) => Promise<{ code: number | null; stdout: string }>

const transfer = 15 * 60_000
/**
 * Runs kubectl. The output goes to a private new file or, up to 16 MiB, to memory. Ctrl+C in a terminal reaches the
 * whole process group, so kubectl gets its own one. Only the signal ends it early.
 */
export const kubectl: Kubectl = async (args, { input, output, timeout = 30_000, signal } = {}) => {
  const child = spawn('kubectl', args, {
    stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'],
    windowsHide: true,
    detached: process.platform !== 'win32',
    timeout,
    signal,
  })
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on('error', (error: NodeJS.ErrnoException) =>
      reject(error.code === 'ENOENT' ? Error(messages.query.missing) : error),
    )
    child.on('close', resolve)
  })
  const parts: Buffer[] = []
  let size = 0
  const reading = output
    ? pipeline(child.stdout!, createWriteStream(output, { flags: 'wx', mode: 0o600, flush: true }))
    : (async () => {
        for await (const part of child.stdout!) {
          size += part.length
          if (size > 16 * 1024 * 1024) child.kill()
          else parts.push(part)
        }
      })()
  // A command that ends early closes its input. Its exit code and the checksums tell whether it worked.
  const writing = input ? pipeline(Readable.from(input), child.stdin!).catch(() => {}) : undefined
  // Wait for all of them, so that nothing writes to the file afterwards.
  const results = await Promise.allSettled([ended, reading, writing])
  for (const result of results) if (result.status === 'rejected') throw result.reason
  const code = await ended
  return { code, stdout: Buffer.concat(parts).toString() }
}

// The same image as in the installer, so that it is usually on the node already.
export const image =
  'docker.io/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202'
const ns = 'astro-servers'
const manager = 'app.kubernetes.io/managed-by'
const runLabel = 'astroctl.mirolab.dev/run'
const labels = z.record(z.string(), z.string())
const metadata = z.object({
  name: z.string(),
  labels: labels.optional(),
  deletionTimestamp: z.null().optional(),
})
const workload = z.object({
  metadata,
  spec: z.object({
    replicas: z.int().min(0).max(1),
    selector: z.object({ matchLabels: labels }),
    template: z.object({
      spec: z.object({
        containers: z.array(
          z.object({
            name: z.string(),
            volumeMounts: z.array(z.object({ name: z.string(), subPath: z.string().optional() })).optional(),
          }),
        ),
      }),
    }),
  }),
  status: z.object({ replicas: z.int().optional() }).optional(),
})
const claim = z.object({
  metadata: metadata.extend({ labels }),
  spec: z.object({ volumeMode: z.literal('Filesystem').optional() }),
  status: z.object({ phase: z.literal('Bound') }),
})
const pod = z.object({
  metadata: z.object({ name: z.string(), labels: labels.optional() }),
  spec: z.object({
    nodeName: z.string().optional(),
    volumes: z
      .array(z.object({ persistentVolumeClaim: z.object({ claimName: z.string() }).optional() }))
      .optional(),
  }),
  status: z.object({ phase: z.string().optional() }).optional(),
})
const over = (item: z.infer<typeof pod>) => ['Succeeded', 'Failed'].includes(item.status?.phase ?? '')

export const folderOf = (server: string) => `saved-${server}-0`
export const podName = (server: string) => `${server}-world-copy`

export type Target = { state: 'stopped' | 'running' | 'changing'; node?: string; others: string[] }
export type Tools = { note: (text: string) => void; signal: AbortSignal }
export function check(signal: AbortSignal) {
  if (signal.aborted) throw Error(messages.world.interrupted)
}

export function cluster(context: string, run: Kubectl) {
  const base = ['--context', context, '--namespace', ns]

  /** Reads a resource. Ctrl+C can end kubectl right after its start, so with a signal that is named first. */
  async function read<T>(
    type: z.ZodType<T>,
    target: string,
    signal?: AbortSignal,
    ...flags: string[]
  ): Promise<T | undefined> {
    const { code, stdout } = await run([
      ...base,
      '--request-timeout=10s',
      'get',
      target,
      '-o',
      'json',
      ...flags,
    ])
    if (code !== 0) {
      if (signal) check(signal)
      throw Error(messages.world.read(target))
    }
    if (!stdout.trim()) return undefined
    try {
      return type.parse(JSON.parse(stdout))
    } catch {
      throw Error(messages.world.unexpected(target))
    }
  }

  /** Checks that the claim belongs to a game server of this layout and tells whether something uses it. */
  async function target(server: string, signal?: AbortSignal): Promise<Target> {
    const name = folderOf(server)
    const game = await read(workload, 'statefulsets.apps/' + server, signal)
    const saved = await read(claim, 'persistentvolumeclaims/' + name, signal)
    const pods = await read(z.object({ items: z.array(pod) }), 'pods', signal)
    const selector = game?.spec.selector.matchLabels ?? {}
    if (
      !game ||
      !saved ||
      !pods ||
      selector['app.kubernetes.io/name'] !== 'astroneer-game' ||
      selector['app.kubernetes.io/instance'] !== server ||
      !Object.entries(selector).every(([key, value]) => saved.metadata.labels[key] === value) ||
      !game.spec.template.spec.containers.some(
        (c) => c.name === 'game' && c.volumeMounts?.some((m) => m.name === 'saved' && m.subPath === 'world'),
      )
    )
      throw Error(messages.world.server(server))
    const users = pods.items.filter(
      (item) => !over(item) && item.spec.volumes?.some((v) => v.persistentVolumeClaim?.claimName === name),
    )
    const own = users.find((item) => item.metadata.name === server + '-0')
    const others = users.filter((item) => item !== own && item.metadata.name !== podName(server))
    return {
      state:
        game.spec.replicas === 0 && !game.status?.replicas && !own
          ? 'stopped'
          : game.spec.replicas === 1 && own?.spec.nodeName
            ? 'running'
            : 'changing',
      node: own?.spec.nodeName,
      others: others.map((item) => item.metadata.name),
    }
  }

  /** Removes the Pod of one run, never one that another run created under the same name. */
  async function remove(id: string) {
    const args = ['delete', 'pods', '-l', `${runLabel}=${id}`, '--wait=true', '--timeout=60s']
    return (await run([...base, ...args], { timeout: 90_000 })).code === 0
  }

  /** Starts the helper Pod. Its fixed name keeps two copies of the same world apart. It ends after an hour. */
  async function open(server: string, writable: boolean, node: string | undefined, { note, signal }: Tools) {
    const name = podName(server)
    const claimName = folderOf(server)
    const existing = await read(pod, 'pods/' + name, signal, '--ignore-not-found')
    const finished = existing && over(existing) ? existing.metadata.labels?.[runLabel] : undefined
    if (existing) {
      try {
        if (!finished || !(await remove(finished))) throw Error(messages.world.busy(name))
      } catch (error) {
        check(signal)
        throw error
      }
    }
    const id = randomUUID()
    const document = {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name, namespace: ns, labels: { [manager]: 'astroctl', [runLabel]: id } },
      spec: {
        ...(node ? { nodeName: node } : {}),
        restartPolicy: 'Never',
        activeDeadlineSeconds: 3600,
        terminationGracePeriodSeconds: 1,
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        securityContext: { seccompProfile: { type: 'RuntimeDefault' } },
        containers: [
          {
            name: 'copy',
            image,
            command: ['sleep', '3600'],
            // The game writes as root and the checker as user 1000.
            securityContext: {
              runAsUser: 0,
              runAsGroup: 0,
              allowPrivilegeEscalation: false,
              readOnlyRootFilesystem: true,
              capabilities: { drop: ['ALL'], add: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID'] },
            },
            volumeMounts: [
              { name: 'saved', mountPath: '/storage/' + claimName, readOnly: !writable },
              { name: 'work', mountPath: '/work' },
            ],
          },
        ],
        volumes: [
          { name: 'saved', persistentVolumeClaim: { claimName } },
          { name: 'work', emptyDir: {} },
        ],
      },
    }
    async function step(args: string[], call: Call) {
      check(signal)
      try {
        const result = await run([...base, ...args], { ...call, signal })
        if (result.code !== 0) check(signal)
        return result
      } catch (error) {
        check(signal)
        throw error
      }
    }
    const close = async () => {
      // Ctrl+C can end kubectl before it gets its own process group. The first
      // delete may already have arrived, so keep the same run label on retry.
      const cleanup = () => remove(id).catch(() => false)
      if (await cleanup()) return
      if (signal.aborted && (await cleanup())) return
      note(messages.world.left(name))
    }
    // Check after acquiring the exclusive helper name and again before writes. A deletion can
    // otherwise finish copying and release its helper while a restore is still waiting to begin.
    const writableNow = async () => {
      check(signal)
      const { code, stdout } = await run([
        '--context',
        context,
        '--namespace',
        router,
        '--request-timeout=10s',
        'get',
        'configmaps/' + lock,
        '--ignore-not-found',
        '-o',
        'name',
      ])
      if (code !== 0 || stdout.trim()) throw Error(messages.deletion.pending(lock))
    }
    try {
      const ready = ['wait', '--for=condition=Ready', 'pod/' + name, '--timeout=300s']
      // The Pod can exist although the answer was lost, so the cleanup starts here.
      const input = [Buffer.from(JSON.stringify(document))]
      check(signal)
      if ((await run([...base, 'create', '-f', '-'], { input })).code !== 0) {
        check(signal)
        throw Error(messages.world.create(name))
      }
      if ((await step(ready, { timeout: 330_000 })).code !== 0) throw Error(messages.world.wait(name))
      if (writable) await writableNow()
    } catch (error) {
      await close()
      throw error
    }

    const root = '/storage/' + claimName
    const command = (words: string[], input?: Buffer[]) => [
      'exec',
      ...(input ? ['-i'] : []),
      name,
      '--',
      ...words,
    ]
    const exec = (words: string[], call: Call = {}) =>
      step(command(words, call.input), { timeout: transfer, ...call })

    return {
      close,

      /** Compare the archived files with the stopped world while the read-only mount is still present. */
      async compare() {
        const result = await exec(['tar', '-dzf', '/work/world.tar.gz', '-C', '/storage'])
        if (result.code !== 0) throw Error(messages.world.transfer('comparison'))
      },

      /** Writes the world to a new private file. A backup needs at least one saved game. */
      async archive(file: string, needsSave: boolean) {
        const packed = await exec(['sh', '-c', packScript, 'sh', '/storage', claimName, '/work/world.tar.gz'])
        const [sha256, size] = packed.stdout.trim().split(' ')
        if (packed.code !== 0 || !/^[a-f0-9]{64}$/.test(sha256))
          throw Error(messages.world.pack(reason(packed.stdout)))
        const part = `${file}.${randomUUID().slice(0, 8)}.part`
        try {
          mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
          // The stream of kubectl exec can end early without an error.
          for (let attempt = 1; ; attempt++) {
            rmSync(part, { force: true })
            const { code } = await exec(['cat', '/work/world.tar.gz'], { output: part })
            if (code === 0 && (await digest(part)) === sha256) break
            if (attempt === 3) throw Error(messages.world.transfer('checksum'))
          }
          const world = (await readWorlds(part)).find((world) => world.folder === claimName)
          const saves = world?.saves ?? []
          if (needsSave && !saves.length) throw Error(messages.world.noSave(server))
          if (existsSync(file)) throw Error(messages.world.exists(file))
          renameSync(part, file)
          return { file, size: Number(size), sha256, saves, settings: world?.settings }
        } catch (error) {
          throw (error as NodeJS.ErrnoException).code ? Error(messages.world.write(file)) : error
        } finally {
          rmSync(part, { force: true })
        }
      },

      async prepare() {
        if ((await exec(['node', '-e', prepareScript, root])).code !== 0) throw Error(messages.world.prepare)
      },

      /** Without settings the ones of the server stay. */
      async upload(saves: Save[], active: string, settings?: Buffer) {
        const list = saves.map(({ file, size, sha256 }) => ({ file, size, sha256 }))
        const head = Buffer.from(
          JSON.stringify({ active, settings: settings?.toString('base64'), saves: list }),
        )
        const input = [head, ...saves.map((save) => save.data!)]
        const total = input.reduce((sum, part) => sum + part.length, 0)
        const hash = createHash('sha256')
        for (const part of input) hash.update(part)
        const sha256 = hash.digest('hex')
        for (let attempt = 1; ; attempt++) {
          const command = ['sh', '-c', receiveScript, 'sh', String(total), '/work/saves']
          const { code, stdout } = await exec(command, { input })
          if (code === 0 && stdout.trim() === sha256) return head.length
          if (attempt === 3) throw Error(messages.world.transfer(code === 0 ? 'checksum' : reason(stdout)))
        }
      },

      /** Writes the uploaded saves next to the world. The world stays as it is. */
      async stage(head: number) {
        const { stdout } = await exec(['node', '-e', stageScript, root, '/work/saves', String(head)])
        const { state, reason } = answer(stdout)
        if (state !== 'staged') throw Error(messages.world.replace(reason))
      },

      /**
       * Replaces the world with the staged one and tells whether that happened. Nobody knows after a lost connection.
       * Ctrl+C does not end this short step.
       */
      async commit() {
        await writableNow()
        const words = command(['node', '-e', commitScript, root])
        const { stdout } = await run([...base, ...words], { timeout: transfer }).catch(() => ({ stdout: '' }))
        return answer(stdout)
      },

      /** Gives a player a category. Repeating it does no harm. After a lost answer a failure proves nothing. */
      async category(player: string, category: 'Admin' | 'Unlisted') {
        for (let attempt = 1; ; attempt++) {
          await writableNow()
          const result = answer((await exec(['node', '-e', categoryScript, root, player, category])).stdout)
          if (attempt > 1 && result.state === 'unchanged') return { ...result, state: 'unknown' as const }
          if (result.state !== 'unknown' || attempt === 3) return result
        }
      },
    }
  }
  return { target, open }
}

const states = ['staged', 'restored', 'unchanged', 'changed', 'same', 'owner'] as const
const outcome = z.object({ state: z.enum(states), reason: z.string() })
function answer(stdout: string): { state: (typeof states)[number] | 'unknown'; reason: string } {
  try {
    return outcome.parse(JSON.parse(stdout))
  } catch {
    return { state: 'unknown', reason: 'connection' }
  }
}
/** The first line that a command printed, without characters that a terminal would obey. */
const reason = (stdout: string) =>
  (stdout.trim().split('\n')[0] || 'connection').replace(/[^\x20-\x7e]/g, '?').slice(0, 200)

export async function digest(file: string) {
  const hash = createHash('sha256')
  for await (const part of createReadStream(file)) hash.update(part)
  return hash.digest('hex')
}
