import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { assets } from './assets.js'
import {
  prepareSite,
  checkSite,
  chooseSite,
  stageRequests,
  gameRequests,
  type InstallOptions,
} from './site.js'
import { parseAllDocuments } from 'yaml'
import { serverId } from './contract.js'
import { messages } from './messages/index.js'
import { privateFile } from './profile.js'

type Run = (args: string[], input?: string) => string
type Target = { context: string; apply?: boolean }
export function context(name: string) {
  if (!name || !name.trim() || name.startsWith('-') || /[\x00-\x1F\x7F]/.test(name))
    throw Error(messages.deploy.context)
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
    throw Error(messages.deploy.command(file))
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
  'deploy/k3s/base/management/registry.json',
  deployRoot + '/overlays/single-node/kustomization.yaml',
]
function checkBundle(path: string) {
  if (
    lstatSync(path).isSymbolicLink() ||
    !required.every((f) => existsSync(join(path, f)) && lstatSync(join(path, f)).isFile())
  )
    throw Error(messages.deploy.source)
  return path
}
function bundle(home: string) {
  return checkBundle(join(home, 'cluster'))
}
export function stage(
  home: string,
  source: string,
  site?: ReturnType<typeof chooseSite>,
  options: InstallOptions = {},
) {
  const root = realpathSync(checkBundle(resolve(source)))
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const target = join(home, 'cluster')
  if (lstatSync(target, { throwIfNoEntry: false })) {
    checkSite(bundle(home), site)
    stageRequests(target, options, false)
    return { path: target, created: false }
  }
  const tmp = mkdtempSync(join(home, '.staging-'))
  try {
    for (const sub of ['docs', 'scripts/k3s', deployRoot]) {
      const from = join(root, sub)
      if (realpathSync(tmp).startsWith(realpathSync(from) + sep)) throw Error(messages.deploy.home)
      cpSync(from, join(tmp, sub), {
        recursive: true,
        filter: (file) => {
          if (lstatSync(file).isSymbolicLink()) throw Error(messages.deploy.symlink)
          const p = relative(root, file).split(sep).join('/')
          return (
            p !== 'deploy/k3s/overlays/site' &&
            !/(^|\/)(\.git|__pycache__|\.env[^/]*|.*\.(key|pem|sav|pyc))$/.test(p)
          )
        },
      })
    }
    // The shared-build helper reads the approved image digest from this one file.
    const updates = join(root, 'cli/updates.json')
    if (existsSync(updates)) {
      if (!lstatSync(updates).isFile() || realpathSync(updates) !== updates)
        throw Error(messages.deploy.symlink)
      mkdirSync(join(tmp, 'cli'))
      cpSync(updates, join(tmp, 'cli/updates.json'))
    }
    if (site) prepareSite(tmp, site)
    stageRequests(tmp, options, true)
    checkBundle(tmp)
    renameSync(tmp, target)
    return { path: target, created: true }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
export function install(home: string, opts: InstallOptions) {
  const site = chooseSite(opts)
  const result = stage(home, opts.source ?? assets, site, opts)
  return site
    ? { ...result, ingress: 'playit', site: join(result.path, deployRoot, 'overlays/site') }
    : result
}
function retained(spec: any) {
  const policy = spec?.persistentVolumeClaimRetentionPolicy
  if (spec?.replicas !== 0 || policy?.whenDeleted !== 'Retain' || policy?.whenScaled !== 'Retain')
    throw Error(messages.deploy.retained)
}
function resources(raw: string) {
  const objects = parseAllDocuments(raw).map((doc) => {
    if (doc.errors.length) throw Error(messages.deploy.kustomize)
    const resource = doc.toJS({ maxAliasCount: 50 })
    if (
      !resource?.metadata?.name ||
      !resource.kind ||
      ['Secret', 'PersistentVolume', 'PersistentVolumeClaim', 'List'].includes(resource.kind)
    )
      throw Error(messages.deploy.resource)
    if (resource.kind === 'StatefulSet') retained(resource.spec)
    return resource
  })
  if (!objects.length) throw Error(messages.deploy.empty)
  return objects
}
export function deploy(home: string, opts: Target & { overlay: string }, run: Run = kubectl) {
  const k = client(opts, run)
  if (!/^[a-z][a-z0-9-]*$/.test(opts.overlay)) throw Error(messages.deploy.overlay)
  const root = join(bundle(home), deployRoot, 'overlays', opts.overlay)
  const objects = resources(k(['kustomize', root]))
  const names = objects.map(({ kind, metadata: m }) => [kind, m.namespace, m.name].filter(Boolean).join('/'))
  if (opts.apply) {
    if (
      opts.overlay.includes('provisioning') ||
      objects.some((r) => r.kind === 'ValidatingWebhookConfiguration')
    )
      throw Error(messages.deploy.provisioning)
    for (const ns of ['astro-servers', 'astro-router']) {
      const existing = JSON.parse(
        k(['-n', ns, 'get', 'statefulsets,deployments,persistentvolumeclaims,pods', '-o', 'json']),
      )
      if (!Array.isArray(existing.items) || existing.items.length) throw Error(messages.deploy.existing(ns))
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
// Servers of the installers before 0.10.0 start the entrypoint of the earlier image, which our own image does not have.
// With the new command either image starts, so a server can change its image and go back.
const copyConfig = 'cp /config/launcher.toml /astrotux/launcher.toml\n'
const launcher = '/usr/local/bin/astro-game-launcher'
function startCommand({ command, args }: { command?: string[]; args?: string[] }) {
  const known =
    isDeepStrictEqual(command, ['/bin/bash', '-ec']) &&
    args?.length === 1 &&
    args[0].replace(/\n$/, '') === copyConfig + 'exec /entrypoint.sh'
  if (!known) return
  return [`${copyConfig}if [ -x ${launcher} ]; then exec ${launcher} serve; fi\nexec /entrypoint.sh\n`]
}
export function upgrade(
  server: string,
  opts: Target & { image: string; gameCpu?: string; gameMemory?: string },
  run: Run = kubectl,
) {
  const k = client(opts, run)
  if (!/^[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}$/.test(opts.image)) throw Error(messages.deploy.image)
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
    throw Error(messages.deploy.owner)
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
    throw Error(messages.deploy.running)
  const requested = gameRequests(opts)
  const resources = containers[i].resources
  const requests = requested && { ...resources?.requests, ...requested }
  const patch: { op: string; path: string; value: unknown }[] = [
    { op: 'test', path: '/metadata/resourceVersion', value: m.resourceVersion },
    { op: 'replace', path: `/spec/template/spec/containers/${i}/image`, value: opts.image },
  ]
  if (requests)
    patch.push({
      op: 'add',
      path: `/spec/template/spec/containers/${i}/resources`,
      value: { ...resources, requests },
    })
  const previous = containers[i].image
  const args = opts.image === previous ? undefined : startCommand(containers[i])
  if (args) patch.push({ op: 'replace', path: `/spec/template/spec/containers/${i}/args`, value: args })
  if (opts.apply) k([...ns, 'patch', 'statefulset', server, '--type=json', '-p', JSON.stringify(patch)])
  return {
    context: opts.context,
    server,
    requests,
    ...(args && { args }),
    previous,
    restart: messages.performance.restart,
    image: opts.image,
    applied: !!opts.apply,
  }
}

function terminalKey() {
  const input = process.stdin
  if (!input.isTTY || !process.stderr.isTTY) throw Error(messages.deploy.terminal)
  const raw = input.isRaw
  const byte = Buffer.alloc(1)
  let text = ''
  process.stderr.write(messages.deploy.keyPrompt)
  input.setRawMode(true)
  try {
    while (text.length <= 1024 && readSync(input.fd, byte, 0, 1, null) === 1) {
      if (byte[0] === 13 || byte[0] === 10) return text
      if (byte[0] === 3 || byte[0] === 4) break
      if (byte[0] === 8 || byte[0] === 127) text = text.slice(0, -1)
      else text += String.fromCharCode(byte[0])
    }
    throw Error(messages.deploy.keyCancelled)
  } finally {
    input.setRawMode(raw)
    process.stderr.write('\n')
  }
}
export function playit(
  opts: Target & { secretFile?: string },
  run: Run = kubectl,
  prompt: () => string = terminalKey,
) {
  const k = client(opts, run)
  const args = ['-n', 'astro-router']
  const exists = k([...args, 'get', 'secret/playit-agent', '--ignore-not-found', '-o', 'name']).trim()
  if (exists && exists !== 'secret/playit-agent') throw Error(messages.deploy.secret)
  if (exists || !opts.apply) return { context: opts.context, configured: !!exists, created: false }
  const secret = (opts.secretFile ? privateFile(opts.secretFile, 1024) : prompt()).trim()
  if (!/^(?:[\da-fA-F]{2})+$/.test(secret)) throw Error(messages.deploy.key)
  try {
    k([...args, 'create', '-f', '-'], {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'playit-agent', namespace: 'astro-router' },
      type: 'Opaque',
      stringData: { 'secret-key': secret },
    })
  } catch (error) {
    if (
      k([...args, 'get', 'secret/playit-agent', '--ignore-not-found', '-o', 'name']).trim() !==
      'secret/playit-agent'
    )
      throw error
    return { context: opts.context, configured: true, created: false }
  }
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
      if (state.server_id !== id) throw Error(messages.deploy.state)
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
