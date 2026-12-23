import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { parseAllDocuments } from 'yaml'
import { serverId } from './contract.js'
import { privateFile } from './profile.js'

type Run = (args: string[], input?: string) => string
type Target = { context: string; apply?: boolean }
export function context(name: string) {
  if (!name || !name.trim() || name.startsWith('-') || /[\x00-\x1F\x7F]/.test(name))
    throw Error('유효한 --context를 명시하세요.')
  return name
}
function command(file: string, args: string[], input?: string) {
  try {
    return execFileSync(file, args, {
      input,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 120000,
      windowsHide: true,
      stdio: 'pipe',
    })
  } catch {
    throw Error(
      `${file} 실행 실패. 도구, 경로, 컨텍스트, 권한과 현재 리소스를 확인하세요. 부분 적용 여부도 확인하세요.`,
    )
  }
}
const kubectl: Run = (args, input) => command('kubectl', args, input)
function client(opts: Target, run: Run) {
  const base = ['--context', context(opts.context), '--request-timeout=20s']
  return (args: string[], input?: unknown) =>
    run([...base, ...args], input === undefined ? undefined : JSON.stringify(input))
}
const deployRoot = 'deploy/k3s'
const required = [
  'docs/SPEC.md',
  'scripts/k3s/install.py',
  deployRoot + '/overlays/single-node/kustomization.yaml',
]
function checkBundle(path: string) {
  if (
    lstatSync(path).isSymbolicLink() ||
    !required.every((f) => existsSync(join(path, f)) && lstatSync(join(path, f)).isFile())
  )
    throw Error('검토된 astroneeer-cluster 루트가 필요합니다. 기존 디렉터리를 덮어쓰지 않습니다.')
  return path
}
function bundle(home: string) {
  return checkBundle(join(home, 'cluster'))
}
export function stage(home: string, source: string) {
  const root = realpathSync(checkBundle(resolve(source)))
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const target = join(home, 'cluster')
  if (existsSync(target)) return { path: bundle(home), created: false }
  const tmp = mkdtempSync(join(home, '.staging-'))
  try {
    for (const sub of ['docs', 'scripts/k3s', deployRoot]) {
      const from = join(root, sub)
      if (realpathSync(tmp).startsWith(realpathSync(from) + sep))
        throw Error('복사할 디렉터리 외부에 --home을 지정하세요.')
      cpSync(from, join(tmp, sub), {
        recursive: true,
        filter: (file) => {
          if (lstatSync(file).isSymbolicLink()) throw Error('설치 트리의 심볼릭 링크는 허용되지 않습니다.')
          const p = relative(root, file).split(sep).join('/')
          return (
            p !== 'deploy/k3s/overlays/site' &&
            !/(^|\/)(\.git|__pycache__|\.env[^/]*|.*\.(key|pem|sav|pyc))$/.test(p)
          )
        },
      })
    }
    checkBundle(tmp)
    renameSync(tmp, target)
    return { path: target, created: true }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
export function install(
  home: string,
  opts: { source?: string; publicIp?: string; publicPort?: string; originIp?: string },
) {
  const dir = opts.source ? undefined : mkdtempSync(join(tmpdir(), 'astroctl-'))
  try {
    const root = opts.source ? resolve(opts.source) : join(dir!, 'cluster')
    if (dir)
      command('git', [
        'clone',
        '--quiet',
        '--depth=1',
        '--branch',
        'main',
        'git@github.com:astroneer-cluster/astroneeer-cluster.git',
        root,
      ])
    if (opts.publicIp || opts.publicPort || opts.originIp) {
      if (!opts.publicIp || !opts.publicPort || !opts.originIp)
        throw Error('Playit 설치에 --public-ip, --public-port, --origin-ip가 필요합니다.')
      helper(checkBundle(root), 'install', [
        '--home',
        home,
        '--ingress',
        'playit',
        '--public-ip',
        opts.publicIp,
        '--public-port',
        opts.publicPort,
        '--origin-ip',
        opts.originIp,
      ])
      return { path: bundle(home), ingress: 'playit' }
    }
    return stage(home, root)
  } finally {
    if (dir) rmSync(dir, { force: true, recursive: true })
  }
}
function helper(root: string, name: string, args: string[]) {
  return command(process.platform === 'win32' ? 'python' : 'python3', [
    '-I',
    '-B',
    join(root, 'scripts/k3s', name + '.py'),
    ...args,
  ])
}
export function reservations(home: string, opts: Target & { inventory: string; registry: string }) {
  const args = [
    '--context',
    context(opts.context),
    '--registry',
    resolve(opts.registry),
    '--inventory',
    resolve(opts.inventory),
  ]
  if (opts.apply) args.push('--apply')
  return { applied: !!opts.apply, result: helper(bundle(home), 'bootstrap-reservations', args).trim() }
}
export function issue(home: string, opts: Target & { ca: string; key: string; clientCa: string }) {
  if (!opts.apply) throw Error('인증서 발급에는 전용 kubeconfig와 --apply가 필요합니다.')
  return {
    result: helper(bundle(home), 'issue-checker', [
      '--context',
      context(opts.context),
      '--ca',
      resolve(opts.ca),
      '--key',
      resolve(opts.key),
      '--client-ca',
      resolve(opts.clientCa),
    ]).trim(),
  }
}

function retained(spec: any) {
  const policy = spec?.persistentVolumeClaimRetentionPolicy
  if (spec?.replicas !== 0 || policy?.whenDeleted !== 'Retain' || policy?.whenScaled !== 'Retain')
    throw Error('게임 복제본 0과 PVC Retain 정책이 필요합니다.')
}
function resources(raw: string) {
  const objects = parseAllDocuments(raw).map((doc) => {
    if (doc.errors.length) throw Error('Kustomize 출력 오류')
    const resource = doc.toJS({ maxAliasCount: 50 })
    if (
      !resource?.metadata?.name ||
      !resource.kind ||
      ['Secret', 'PersistentVolume', 'PersistentVolumeClaim', 'List'].includes(resource.kind)
    )
      throw Error('예상하지 않은 리소스입니다. 자격 증명과 영구 볼륨은 별도로 관리하세요.')
    if (resource.kind === 'StatefulSet') retained(resource.spec)
    return resource
  })
  if (!objects.length) throw Error('비어 있는 오버레이입니다.')
  return objects
}
export function deploy(home: string, opts: Target & { overlay: string }, run: Run = kubectl) {
  const k = client(opts, run)
  if (!/^[a-z][a-z0-9-]*$/.test(opts.overlay)) throw Error('잘못된 오버레이 이름')
  const root = join(bundle(home), deployRoot, 'overlays', opts.overlay)
  const objects = resources(k(['kustomize', root]))
  const names = objects.map(({ kind, metadata: m }) => [kind, m.namespace, m.name].filter(Boolean).join('/'))
  if (opts.apply) {
    if (
      opts.overlay.includes('provisioning') ||
      objects.some((r) => r.kind === 'ValidatingWebhookConfiguration')
    )
      throw Error('프로비저닝은 docs/provisioning.md의 단계별 승인 절차가 필요합니다.')
    for (const ns of ['astro-servers', 'astro-router']) {
      const existing = JSON.parse(
        k(['-n', ns, 'get', 'statefulsets,deployments,persistentvolumeclaims,pods', '-o', 'json']),
      )
      if (!Array.isArray(existing.items) || existing.items.length)
        throw Error(`${ns}에 기존 리소스가 있습니다. 신규 설치 전용입니다.`)
    }
    const nsList = JSON.parse(k(['get', 'namespaces', '-o', 'json'])).items
    const fresh = objects.filter(
      (r) => r.kind !== 'Namespace' || !nsList.some((n: any) => n.metadata.name === r.metadata.name),
    )
    // Create is intentionally non-replacing even if a workload appears after preflight.
    k(['create', '-f', '-', '-o', 'name'], { apiVersion: 'v1', kind: 'List', items: fresh })
  }
  return { context: opts.context, overlay: opts.overlay, applied: !!opts.apply, resources: names }
}
export function upgrade(server: string, opts: Target & { image: string }, run: Run = kubectl) {
  const k = client(opts, run)
  if (!/^[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}$/.test(opts.image))
    throw Error('다이제스트로 고정된 이미지가 필요합니다.')
  const ns = ['-n', 'astro-servers']
  const sts = JSON.parse(k([...ns, 'get', 'statefulset', serverId(server), '-o', 'json']))
  const { metadata: m, spec } = sts
  retained(spec)
  if (
    m.name !== server ||
    m.namespace !== 'astro-servers' ||
    !m.resourceVersion ||
    m.deletionTimestamp ||
    m.labels?.['app.kubernetes.io/name'] !== 'astroneer-game' ||
    m.ownerReferences?.length ||
    Object.keys(m.labels).some((l) => l.includes('registration'))
  )
    throw Error('정적 게임 서버의 소유권을 확인하세요.')
  const containers = spec.template.spec.containers
  const i = containers.findIndex((c: any) => c.name === 'game')
  const pods = JSON.parse(k([...ns, 'get', 'pods', '-o', 'json'])).items
  if (
    i < 0 ||
    pods.some(
      (p: any) =>
        p.metadata.name === server + '-0' ||
        p.spec.volumes?.some((v: any) => v.persistentVolumeClaim?.claimName === 'saved-' + server + '-0'),
    )
  )
    throw Error('게임 컨테이너 또는 기존 Pod의 종료를 확인하세요.')
  const patch = [
    { op: 'test', path: '/metadata/resourceVersion', value: m.resourceVersion },
    { op: 'replace', path: `/spec/template/spec/containers/${i}/image`, value: opts.image },
  ]
  if (opts.apply) k([...ns, 'patch', 'statefulset', server, '--type=json', '-p', JSON.stringify(patch)])
  return {
    context: opts.context,
    server,
    previous: containers[i].image,
    image: opts.image,
    applied: !!opts.apply,
  }
}

export function playit(opts: Target & { secretFile?: string }, run: Run = kubectl) {
  const k = client(opts, run)
  const args = ['-n', 'astro-router']
  const exists = k([...args, 'get', 'secret/playit-agent', '--ignore-not-found', '-o', 'name']).trim()
  if (exists && exists !== 'secret/playit-agent') throw Error('Playit Secret 식별 오류')
  if (exists || !opts.apply) return { context: opts.context, configured: !!exists, created: false }
  if (!opts.secretFile) throw Error('Playit 키 파일이 필요합니다.')
  const secret = privateFile(opts.secretFile, 1024).trim()
  if (!/^(?:[\da-fA-F]{2})+$/.test(secret)) throw Error('Playit 키는 16진수여야 합니다.')
  k([...args, 'create', '-f', '-'], {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: 'playit-agent', namespace: 'astro-router' },
    type: 'Opaque',
    stringData: { 'secret-key': secret },
  })
  return { context: opts.context, configured: true, created: true }
}
export function bootstrap(home: string, opts: Target, run: Run = kubectl) {
  const k = client(opts, run)
  const registry = JSON.parse(
    readFileSync(join(bundle(home), deployRoot, 'base/management/registry.json'), 'utf8'),
  )
  const servers = registry.servers.map(({ server_id: id }: { server_id: string }) => {
    const name = 'astro-router-state-' + serverId(id)
    const ns = ['-n', 'astro-router']
    const value = k([...ns, 'get', 'configmap', name, '--ignore-not-found', '-o', 'json'])
    if (value) {
      const state = JSON.parse(JSON.parse(value).data['state.json'])
      if (state.server_id !== id) throw Error('라우터 상태의 소유자가 다릅니다.')
      return { name, action: 'preserved' }
    }
    if (opts.apply)
      k([...ns, 'create', '-f', '-'], {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name, namespace: 'astro-router' },
        data: { 'state.json': JSON.stringify({ server_id: id, intent: 'automatic', operations: [] }) },
      })
    return { name, action: opts.apply ? 'created' : 'planned' }
  })
  return { context: opts.context, servers }
}
