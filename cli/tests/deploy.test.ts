import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stage, deploy, playit, bootstrap, upgrade } from '../src/deploy.js'
const home = mkdtempSync(join(tmpdir(), 'astroctl deck '))
const source = join(home, 'source')
const site = 'deploy/k3s/overlays/single-node/kustomization.yaml'
const registry = 'deploy/k3s/base/management/registry.json'
const game = { 'app.kubernetes.io/name': 'astroneer-game' }
const ctx = 'remote'
const resources = [
  ...['astro-servers', 'astro-router'].map((name) => ({
    apiVersion: 'v1',
    kind: 'Namespace',
    metadata: { name },
  })),
  {
    apiVersion: 'apps/v1',
    kind: 'StatefulSet',
    metadata: { name: 'factory', namespace: 'astro-servers', labels: game, resourceVersion: '12' },
    spec: {
      replicas: 0,
      persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Retain', whenScaled: 'Retain' },
      template: { spec: { containers: [{ name: 'game', image: 'old' }] } },
    },
  },
]
let calls: { args: string[]; input?: string }[] = []
let replies: string[] = []
const run = (args: string[], input?: string) => {
  calls.push({ args, input })
  return replies.shift() ?? ''
}
function write(file: string, contents: string) {
  mkdirSync(join(source, file, '..'), { recursive: true })
  writeFileSync(join(source, file), contents)
}
beforeEach(() => {
  calls = []
  replies = []
  write(site, 'resources: []')
  write(registry, JSON.stringify({ servers: [{ server_id: 'factory' }] }))
  write('docs/SPEC.md', 'spec')
  write('scripts/k3s/README.md', '')
  write('deploy/k3s/overlays/site/private.txt', 'blocked')
  stage(home, source)
})
afterEach(() => rmSync(home, { recursive: true, force: true }))
it('stages a trusted tree once and preserves operator edits and excludes generated site', () => {
  const target = join(home, 'cluster', site)
  writeFileSync(target, 'edited')
  stage(home, source)
  expect(readFileSync(target, 'utf8')).toBe('edited')
  expect(() => readFileSync(join(home, 'cluster/deploy/k3s/overlays/site/private.txt'))).toThrow()
})
it('previews resource names, refuses to reapply a zero-replica overlay to existing workloads', () => {
  replies = [resources.map((x) => JSON.stringify(x)).join('\n---\n')]
  const opts = { context: ctx, overlay: 'single-node' }
  expect(JSON.stringify(deploy(home, opts, run))).toContain('factory')
  expect(calls).toHaveLength(1)
  replies = [
    resources.map((x) => JSON.stringify(x)).join('\n---\n'),
    JSON.stringify({ items: [resources[2]] }),
  ]
  expect(() => deploy(home, { ...opts, apply: true }, run)).toThrow()
  expect(calls.every((c) => !c.args.some((a) => ['create', 'apply', 'patch'].includes(a)))).toBe(true)
})
it('refuses traversal, missing context, unsafe retention and secrets in manifests', () => {
  for (const overlay of ['../other', '/bad', '--namespace'])
    expect(() => deploy(home, { context: ctx, overlay }, run)).toThrow()
  expect(() => deploy(home, { context: '', overlay: 'single-node' }, run)).toThrow()
  expect(calls).toEqual([])
  for (const manifest of [
    'kind: Secret\nmetadata: {name: x}',
    JSON.stringify(resources[2]).replace('Retain', 'Delete'),
  ]) {
    replies = [manifest]
    expect(() => deploy(home, { context: ctx, overlay: 'single-node', apply: true }, run)).toThrow()
  }
  expect(calls).toHaveLength(2)
})
it('uses create-only on a fresh install with an explicit context', () => {
  replies = [
    resources.map((x) => JSON.stringify(x)).join('\n---\n'),
    '{"items":[]}',
    '{"items":[]}',
    '{"items":[]}',
  ]
  deploy(home, { context: ctx, overlay: 'single-node', apply: true }, run)
  expect(calls.some((c) => c.args.includes('create') && c.input?.includes('factory'))).toBe(true)
  expect(calls.every((c) => c.args.includes(ctx) && !c.args.includes('apply'))).toBe(true)
})
it('never puts a Playit key on argv and preserves an existing secret', () => {
  const key = 'ab'.repeat(24),
    file = join(home, 'key')
  writeFileSync(file, key, { mode: 0o600 })
  playit({ context: ctx, secretFile: file, apply: true }, run)
  expect(calls.some((c) => c.args.includes('create') && c.input?.includes(key))).toBe(true)
  expect(JSON.stringify(calls.map((c) => c.args))).not.toContain(key)
  calls = []
  replies = ['secret/playit-agent']
  playit({ context: ctx, secretFile: 'absent', apply: true }, run)
  expect(calls).toHaveLength(1)
})
it('preserves router intent and fails closed on conflicting lifecycle ownership', () => {
  replies = [JSON.stringify({ data: { 'state.json': '{"server_id":"factory","intent":"stopped"}' } })]
  bootstrap(home, { context: ctx, apply: true }, run)
  expect(calls).toHaveLength(1)
  replies = [JSON.stringify({ data: { 'state.json': '{"server_id":"other"}' } })]
  expect(() => bootstrap(home, { context: ctx, apply: true }, run)).toThrow()
  expect(calls).toHaveLength(2)
})
it('previews and applies requests to a stopped game preserving other resources', () => {
  const opts = { context: ctx, image: 'ghcr.io/owner/app@sha256:' + 'a'.repeat(64), gameCpu: '1000m' }
  const old = JSON.stringify(resources[2]).replace(
    '"image":"old"',
    '"image":"old","resources":{"requests":{"memory":"1Gi"},"limits":{"memory":"4Gi"}}',
  )
  replies = [old, '{"items":[]}', old, '{"items":[]}']
  expect(upgrade('factory', opts, run).requests).toEqual({ cpu: '1', memory: '1Gi' })
  expect(calls.some((c) => c.args.includes('patch'))).toBe(false)
  upgrade('factory', { ...opts, apply: true }, run)
  const ops = JSON.parse(calls.at(-1)!.args.at(-1)!)
  expect(ops.at(-1)).toEqual({
    op: 'add',
    path: '/spec/template/spec/containers/0/resources',
    value: { requests: { cpu: '1', memory: '1Gi' }, limits: { memory: '4Gi' } },
  })
})
it('changes the start command of an installed game together with its image so that both launchers work', () => {
  const bash = ['/bin/bash', '-ec']
  const legacy = 'cp /config/launcher.toml /astrotux/launcher.toml\nexec /entrypoint.sh\n'
  const own = '/usr/local/bin/astro-game-launcher'
  const both = legacy.replace('exec', 'if [ -x ' + own + ' ]; then exec ' + own + ' serve; fi\nexec')
  const image = 'ghcr.io/owner/app@sha256:' + 'a'.repeat(64)
  function change(
    start: string,
    { command = bash, current = 'old', more = [] as string[], apply = false } = {},
  ) {
    const container = JSON.stringify({ image: current, command, args: [start, ...more] }).slice(1, -1)
    replies = [JSON.stringify(resources[2]).replace('"image":"old"', () => container), '{"items":[]}']
    return upgrade('factory', { context: ctx, image, apply }, run).args
  }
  expect(change(legacy)).toEqual([both])
  // Kustomize drops the last line break of the command that the installer writes.
  expect(change(legacy.trimEnd())).toEqual([both])
  change(legacy, { apply: true })
  expect(JSON.parse(calls.at(-1)!.args.at(-1)!)).toEqual([
    { op: 'test', path: '/metadata/resourceVersion', value: '12' },
    { op: 'replace', path: '/spec/template/spec/containers/0/image', value: image },
    { op: 'replace', path: '/spec/template/spec/containers/0/args', value: [both] },
  ])
  // The way back, a change of the requests alone and every command of somebody else keep the command.
  expect(change(both)).toBeUndefined()
  expect(change(legacy, { current: image })).toBeUndefined()
  expect(change(legacy, { command: ['/custom'] })).toBeUndefined()
  expect(change(legacy, { more: ['more'] })).toBeUndefined()
  expect(change('if false; then\nexec /entrypoint.sh\nfi\nexec /custom.sh\n')).toBeUndefined()
  for (const end of ['\r', '\u00a0', '\n\n']) expect(change(legacy.trimEnd() + end)).toBeUndefined()
  expect(change('serve')).toBeUndefined()
  // The installer writes the same command.
  expect(readFileSync('scripts/k3s/ubuntu-setup.sh', 'utf8').replace(/^ +/gm, '')).toContain(both)
})
it('upgrades one stopped static game with a version precondition and never changes replicas or PVCs', () => {
  const opts = { context: ctx, image: 'ghcr.io/owner/app@sha256:' + 'a'.repeat(64), apply: true }
  replies = [JSON.stringify(resources[2]).replace('"replicas":0', '"replicas":1')]
  expect(() => upgrade('factory', opts, run)).toThrow()
  replies = [JSON.stringify(resources[2]), '{"items":[]}']
  expect(upgrade('factory', opts, run).restart).toBeTruthy()
  const patch = calls.find((c) => c.args.includes('patch'))!
  const ops = JSON.parse(patch.args[patch.args.indexOf('-p') + 1])
  expect(ops).toEqual([
    { op: 'test', path: '/metadata/resourceVersion', value: '12' },
    { op: 'replace', path: '/spec/template/spec/containers/0/image', value: opts.image },
  ])
})
