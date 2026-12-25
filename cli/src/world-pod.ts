import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { messages } from './messages/index.js'
import { readWorlds, type Save } from './world-archive.js'
import { packScript, prepareScript, receiveScript, replaceScript } from './world-scripts.js'

type Call = { input?: Buffer[]; output?: string; timeout?: number }
export type Kubectl = (args: string[], call?: Call) => Promise<{ code: number | null; stdout: string }>

const transfer = 15 * 60_000
/** Runs kubectl. The output goes to a private new file or, up to 16 MiB, to memory. */
export const kubectl: Kubectl = async (args, { input, output, timeout = 30_000 } = {}) => {
  const child = spawn('kubectl', args, {
    stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout,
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
  const [code] = await Promise.all([ended, reading, writing])
  return { code, stdout: Buffer.concat(parts).toString() }
}

// The same image as in the installer, so that it is usually on the node already.
export const image =
  'docker.io/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202'
const ns = 'astro-servers'
const manager = 'app.kubernetes.io/managed-by'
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
export type Tools = { note: (text: string) => void; check: () => void }

export function cluster(context: string, run: Kubectl) {
  const base = ['--context', context, '--namespace', ns]

  async function read<T>(type: z.ZodType<T>, target: string, ...flags: string[]): Promise<T | undefined> {
    const { code, stdout } = await run([
      ...base,
      '--request-timeout=10s',
      'get',
      target,
      '-o',
      'json',
      ...flags,
    ])
    if (code !== 0) throw Error(messages.world.read(target))
    if (!stdout.trim()) return undefined
    try {
      return type.parse(JSON.parse(stdout))
    } catch {
      throw Error(messages.world.unexpected(target))
    }
  }

  /** Checks that the claim belongs to a game server of this layout and tells whether something uses it. */
  async function target(server: string): Promise<Target> {
    const name = folderOf(server)
    const game = await read(workload, 'statefulsets.apps/' + server)
    const saved = await read(claim, 'persistentvolumeclaims/' + name)
    const pods = await read(z.object({ items: z.array(pod) }), 'pods')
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

  async function remove(server: string) {
    const name = podName(server)
    const args = ['delete', 'pod', name, '--ignore-not-found', '--wait=true', '--timeout=60s']
    return (await run([...base, ...args], { timeout: 90_000 })).code === 0
  }

  /** Starts the helper Pod. Its fixed name keeps two copies of the same world apart. It ends after an hour. */
  async function open(server: string, writable: boolean, node: string | undefined, { note, check }: Tools) {
    const name = podName(server)
    const claimName = folderOf(server)
    const existing = await read(pod, 'pods/' + name, '--ignore-not-found')
    if (existing && (existing.metadata.labels?.[manager] !== 'astroctl' || !over(existing)))
      throw Error(messages.world.busy(name))
    if (existing && !(await remove(server))) throw Error(messages.world.busy(name))
    const document = {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name, namespace: ns, labels: { [manager]: 'astroctl' } },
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
    const created = await run([...base, 'create', '-f', '-'], {
      input: [Buffer.from(JSON.stringify(document))],
    })
    if (created.code !== 0) throw Error(messages.world.create(name))
    const close = async () => {
      if (!(await remove(server).catch(() => false))) note(messages.world.left(name))
    }
    try {
      const ready = ['wait', '--for=condition=Ready', 'pod/' + name, '--timeout=300s']
      if ((await run([...base, ...ready], { timeout: 330_000 })).code !== 0)
        throw Error(messages.world.wait(name))
    } catch (error) {
      await close()
      throw error
    }

    const root = '/storage/' + claimName
    const exec = (command: string[], call: Call = {}) => {
      check()
      return run([...base, 'exec', ...(call.input ? ['-i'] : []), name, '--', ...command], {
        timeout: transfer,
        ...call,
      })
    }

    return {
      close,

      /** Writes the world to a new private file. Without saved games it writes nothing. */
      async archive(file: string) {
        const packed = await exec(['sh', '-c', packScript, 'sh', '/storage', claimName, '/work/world.tar.gz'])
        const [sha256, size] = packed.stdout.trim().split(' ')
        if (packed.code !== 0 || !/^[a-f0-9]{64}$/.test(sha256)) throw Error(messages.world.pack)
        const part = `${file}.${randomUUID().slice(0, 8)}.part`
        try {
          mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
          // The stream of kubectl exec can end early without an error.
          for (let attempt = 1; ; attempt++) {
            rmSync(part, { force: true })
            const { code } = await exec(['cat', '/work/world.tar.gz'], { output: part })
            if (code === 0 && (await digest(part)) === sha256) break
            if (attempt === 3) throw Error(messages.world.transfer)
          }
          const saves = (await readWorlds(part)).find((world) => world.folder === claimName)?.saves ?? []
          if (!saves.length) return undefined
          if (existsSync(file)) throw Error(messages.world.exists(file))
          renameSync(part, file)
          return { file, size: Number(size), sha256, saves }
        } catch (error) {
          throw (error as NodeJS.ErrnoException).code ? Error(messages.world.write(file)) : error
        } finally {
          rmSync(part, { force: true })
        }
      },

      async prepare() {
        if ((await exec(['node', '-e', prepareScript, root])).code !== 0) throw Error(messages.world.prepare)
      },

      async upload(saves: Save[], active: string) {
        const list = saves.map(({ file, size, sha256 }) => ({ file, size, sha256 }))
        const head = Buffer.from(JSON.stringify({ active, saves: list }))
        const input = [head, ...saves.map((save) => save.data!).filter((data) => data.length)]
        const total = input.reduce((sum, part) => sum + part.length, 0)
        const hash = createHash('sha256')
        for (const part of input) hash.update(part)
        const sha256 = hash.digest('hex')
        for (let attempt = 1; ; attempt++) {
          const command = ['sh', '-c', receiveScript, 'sh', String(total), '/work/saves']
          const { code, stdout } = await exec(command, { input })
          if (code === 0 && stdout.trim() === sha256) return head.length
          if (attempt === 3) throw Error(messages.world.transfer)
        }
      },

      /** Tells whether the world was replaced. After a lost connection nobody knows. */
      async replace(head: number): Promise<{ state: 'restored' | 'unchanged' | 'unknown'; reason: string }> {
        const command = ['node', '-e', replaceScript, root, '/work/saves', String(head)]
        const { stdout } = await exec(command).catch(() => ({ stdout: '' }))
        try {
          return z
            .object({ state: z.enum(['restored', 'unchanged']), reason: z.string().default('') })
            .parse(JSON.parse(stdout))
        } catch {
          return { state: 'unknown', reason: '' }
        }
      },
    }
  }
  return { target, open }
}

async function digest(file: string) {
  const hash = createHash('sha256')
  for await (const part of createReadStream(file)) hash.update(part)
  return hash.digest('hex')
}
