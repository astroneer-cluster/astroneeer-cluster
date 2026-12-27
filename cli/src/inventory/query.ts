import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { messages } from '../messages/index.js'

const execute = promisify(execFile)
export type Run = (args: string[]) => Promise<string>

export const runKubectl: Run = async (args) => {
  const { stdout } = await execute('kubectl', args, {
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
    windowsHide: true,
  })
  return stdout
}

const networking = ['services', 'ingresses', 'pods', 'deployments', 'statefulsets', 'daemonsets'] as const
const namespaced = [...networking, 'networkpolicies', 'persistentvolumeclaims'] as const
const global = ['namespaces', 'nodes', 'storageclasses'] as const
type Kind = (typeof namespaced | typeof global)[number]

// Project only public inventory fields. Keep unknown API objects, logs and kubectl diagnostics private.
export type Fields = Record<string, unknown>
export function object(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {}
}
export function rows(value: unknown): Fields[] {
  return Array.isArray(value) ? value.map(object) : []
}
export function str(value: unknown, fallback = '') {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '') : fallback
}

export function id(item: Fields) {
  const meta = object(item.metadata)
  return { namespace: str(meta.namespace), name: str(meta.name) }
}

function failure(error: unknown) {
  const detail = object(error)
  // The error message repeats --request-timeout and kubectl prints addresses with ?timeout=10s.
  // Neither of them means that the lookup timed out.
  const written = 'stderr' in detail ? detail.stderr : detail.message
  const message = str(written).replace(/[?&]timeout=\w+/g, '')
  if (detail.code === 'ENOENT') return messages.query.missing
  // kubectl repeats the name of the context, which can contain any of the words below.
  if (/context ".*" does not exist/.test(message)) return messages.query.failed
  if (/forbidden/i.test(message)) return messages.query.forbidden
  if (/unauthorized|must be logged in/i.test(message)) return messages.query.unauthorized
  if (detail.killed || /timeout|timed out|deadline exceeded/i.test(message)) return messages.query.timeout
  if (detail.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return messages.query.size
  if (error instanceof SyntaxError) return messages.query.format
  return messages.query.failed
}

export async function collect(
  mode: string | Kind[],
  context: string,
  namespace: string | undefined,
  run: Run,
) {
  if (!context.trim() || context.startsWith('-') || str(context) !== context) {
    throw new Error(messages.query.context)
  }
  if (
    namespace !== undefined &&
    (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(namespace) || namespace.length > 63)
  ) {
    throw new Error(messages.query.namespace)
  }
  const kinds: Kind[] = Array.isArray(mode)
    ? mode
    : mode === 'namespaces'
      ? ['namespaces']
      : mode === 'ports'
        ? [...networking]
        : namespace
          ? [...namespaced]
          : [...global, ...namespaced]

  const results = new Map<Kind, Fields[]>()
  const errors: string[] = []
  async function read(kind: Kind) {
    const args = ['--context', context, '--request-timeout=10s', 'get', kind, '-o', 'json']
    if (kind === 'namespaces' && namespace) args.push('--field-selector', 'metadata.name=' + namespace)
    if (namespaced.some((name) => name === kind)) {
      args.push(...(namespace ? ['--namespace', namespace] : ['--all-namespaces']))
    }
    try {
      const { items } = object(JSON.parse(await run(args)))
      if (!Array.isArray(items) || items.some((item) => !id(object(item)).name)) throw new SyntaxError()
      results.set(
        kind,
        rows(items).sort((a, b) => {
          const left = id(a),
            right = id(b)
          return left.namespace.localeCompare(right.namespace) || left.name.localeCompare(right.name)
        }),
      )
    } catch (error) {
      errors.push(`${kind}  ${failure(error)}`)
    }
  }

  // Limit concurrent child processes when using a credential plugin.
  for (let start = 0; start < kinds.length; start += 4) {
    await Promise.all(kinds.slice(start, start + 4).map(read))
  }
  return {
    list: (kind: Kind) => results.get(kind) ?? [],
    known: (kind: Kind) => results.has(kind),
    errors: errors.sort(),
  }
}

export type Snapshot = Awaited<ReturnType<typeof collect>>
