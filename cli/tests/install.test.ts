import { expect, it, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseAllDocuments } from 'yaml'
import { install, playit } from '../src/deploy.js'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'astroctl install '))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))
const site = { ingress: 'playit', publicIp: '192.0.2.55', originIp: '10.43.0.77', publicPort: '35769' }
it('stages trusted source without invoking git or python and retains edits', () => {
  const first = install(home, { source: '.' })
  expect(first.created).toBe(true)
  const manifest = join(first.path, 'deploy/k3s/overlays/single-node/kustomization.yaml')
  writeFileSync(manifest, 'local')
  expect(install(home, { source: '.' }).created).toBe(false)
  expect(readFileSync(manifest, 'utf8')).toBe('local')
  expect(() => install(home, { ...site, source: '.' })).toThrow()
  if (process.platform !== 'win32') expect(statSync(first.path).mode & 0o777).toBe(0o700)
})
it('validates the tunnel, deduplicates settings and prevents direct reinstall over a site', () => {
  for (const input of [
    { ingress: 'direct' },
    { originIp: '1.2.3.4' },
    { publicIp: '10.0.0.1' },
    { publicIp: '224.1.1.1' },
    { publicPort: '035769' },
    { publicPort: '65536' },
    { publicPort: '18778' },
    { originIp: undefined },
  ]) {
    expect(() => install(home, { ...site, ...input, source: '.' })).toThrow()
    expect(existsSync(join(home, 'cluster'))).toBe(false)
  }
  const opts = { ...site, source: '.' }
  const first = install(home, opts)
  const manifest = join(first.path, 'deploy/k3s/overlays/site/kustomization.yaml')
  writeFileSync(manifest, 'local')
  expect(install(home, opts).created).toBe(false)
  expect(() => install(home, { ...opts, publicPort: '12344' })).toThrow()
  expect(() => install(home, { source: '.' })).toThrow()
  expect(readFileSync(manifest, 'utf8')).toBe('local')
})
it('renders the pilot with the assigned port and untouched peer', () => {
  const { path } = install(home, { ...site, source: '.' })
  function render(name: string) {
    return parseAllDocuments(
      execFileSync('kubectl', ['kustomize', join(path, 'deploy/k3s/overlays', name)], { encoding: 'utf8' }),
    ).map((x) => x.toJS())
  }
  const docs = render('site')
  const find = (kind: string, name: string, list = docs) =>
    list.find((x) => x.kind === kind && x.metadata.name === name)
  const agent = find('Deployment', 'playit-agent').spec
  expect(agent).toMatchObject({
    replicas: 1,
    strategy: { type: 'Recreate' },
    template: { spec: { automountServiceAccountToken: false, serviceAccountName: 'playit-agent' } },
  })
  expect(agent.template.spec.containers[0].args).toContain('--secret-path=/etc/playit/secret-key')
  expect(docs.some((x) => x.kind === 'Secret')).toBe(false)
  expect(find('Service', 'factory-relay').spec).toMatchObject({
    clusterIP: site.originIp,
    ports: [{ port: 35769, targetPort: 'factory', protocol: 'UDP' }],
  })
  expect(find('Service', 'factory-game').spec.ports[0]).toMatchObject({ port: 35769, targetPort: 'game' })
  const pod = find('StatefulSet', 'factory').spec.template.spec
  expect(pod.initContainers.at(-1).args).toContain('$(PUBLIC_IP)')
  expect(pod.containers[0].ports[0].containerPort).toBe(35769)
  expect(find('StatefulSet', 'second')).toEqual(
    find('StatefulSet', 'second', render('single-node-lifecycle-relay')),
  )
  const { servers } = JSON.parse(readFileSync(join(path, 'deploy/k3s/overlays/site/registry.json'), 'utf8'))
  expect(servers[0]).toMatchObject({
    endpoint: '192.0.2.55:35769',
    listener_port: 35769,
    game_service_port: 35769,
  })
  expect(servers[1].endpoint).toBe('192.0.2.2:8777')
})
it('rechecks a concurrent Playit create without replacing a key', () => {
  const file = join(home, 'key')
  writeFileSync(file, 'abcd', { mode: 0o600 })
  let reads = 0
  const result = playit({ context: 'isolated', secretFile: file, apply: true }, (args) => {
    if (args.includes('get')) return reads++ ? 'secret/playit-agent' : ''
    throw Error('lost response')
  })
  expect(result).toMatchObject({ configured: true, created: false })
  expect(reads).toBe(2)
})

it('does not request a key until a missing Secret will be created', () => {
  let prompts = 0
  const prompt = () => {
    prompts++
    return 'ce'.repeat(24)
  }
  const options = { context: 'isolated', apply: true }
  playit(options, () => 'secret/playit-agent', prompt)
  playit({ ...options, apply: false }, () => '', prompt)
  expect(prompts).toBe(0)
  playit(options, () => '', prompt)
  expect(prompts).toBe(1)
  expect(() =>
    playit(
      options,
      () => '',
      () => 'sensitive-invalid',
    ),
  ).toThrow(/hexadecimal/)
})
