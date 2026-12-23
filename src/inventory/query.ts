import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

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
  const message = str(detail.stderr) + str(detail.message)
  if (detail.code === 'ENOENT') return 'kubectl 실행 파일을 PATH에서 찾을 수 없습니다.'
  if (/forbidden/i.test(message)) return 'RBAC 권한 부족. 해당 리소스의 조회 권한을 확인하세요.'
  if (/unauthorized|must be logged in/i.test(message)) return 'Kubernetes 인증 실패. kubeconfig를 확인하세요.'
  if (detail.killed || /timeout|timed out/i.test(message)) return '조회 시간 초과'
  if (detail.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
    return '응답 크기 초과. --namespace로 범위를 줄이세요.'
  if (error instanceof SyntaxError) return '올바른 Kubernetes 응답이 아닙니다.'
  return '조회 실패. kubectl 컨텍스트와 연결을 확인하세요.'
}

export async function collect(mode: string, context: string, namespace: string | undefined, run: Run) {
  if (!context.trim() || context.startsWith('-') || str(context) !== context) {
    throw new Error('조회할 K3s 컨텍스트를 --context NAME으로 지정하세요.')
  }
  if (
    namespace !== undefined &&
    (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(namespace) || namespace.length > 63)
  ) {
    throw new Error('올바른 --namespace 이름을 지정하세요.')
  }
  const kinds: Kind[] =
    mode === 'namespaces'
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
