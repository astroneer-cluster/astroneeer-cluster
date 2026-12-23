import { it, expect, describe } from 'vitest'
import { spawnSync, execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { mkdtempSync, copyFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse, parseAllDocuments } from 'yaml'
import { main as registration, checkRegistration } from '../src/exercises/verify-registration.js'
import { main as hold } from '../src/exercises/verify-world-reattachment-hold.js'
import { main as lifecycle, exercise } from '../src/exercises/verify-lifecycle.js'
it('requires a named context before reading secrets or invoking kubectl', async () => {
  await expect(hold(['--context', 'production'])).rejects.toThrow(/k3d-astroneer-exclusion/)
  await expect(registration(['--context', ' '])).rejects.toThrow(/context/)
  await expect(
    lifecycle(['--context', ' ', '--operator', 'unused', '--viewer', 'unused', '--host', 'test']),
  ).rejects.toThrow(/context/)
})
it('only schema rejections count, and valid creation must discard status', () => {
  expect(() => checkRegistration(() => ({ status: 1, stdout: '', stderr: 'connection refused' }))).toThrow(
    /schema/,
  )
  expect(() => checkRegistration(() => ({ status: 0, stdout: '{}', stderr: '' }))).toThrow(/schema/)
  let writes = 0
  expect(() =>
    checkRegistration((args, body) => {
      if (args.includes('--dry-run=server')) return { status: 1, stdout: '', stderr: 'is invalid' }
      ++writes
      expect(args).toContain('create')
      expect(body.metadata.name).toMatch(/^contract-[0-9a-f]{16}$/)
      expect(body.spec.serverId).toBe(body.metadata.name)
      return { status: 0, stdout: JSON.stringify({ ...body, metadata: { uid: 'u' } }), stderr: '' }
    }),
  ).toThrow(/discard status/)
  expect(writes).toBe(1)
})
it('concurrent starts reuse the key and an unchanged retained claim is required after control replacement', async () => {
  const keys: string[] = []
  const path = '/api/factory/operations/router-id'
  const client = {
    operator: 'operator',
    viewer: 'viewer',
    async request(
      method: string,
      url: string,
      status: number | readonly number[],
      token?: string,
      _body?: unknown,
      headers?: Record<string, string>,
    ): Promise<[any, string | undefined]> {
      if (method === 'GET' && url.endsWith('/status'))
        return [{ server_id: url.split('/')[2], local: { state: 'ready' } }, undefined]
      if (method === 'POST') {
        if (token === 'operator') keys.push(headers!['Idempotency-Key'])
        return [
          {
            server_id: 'factory',
            operation_id: 'router-id',
            state: status === 200 ? 'succeeded' : 'running',
          },
          path,
        ]
      }
      return [{ state: 'succeeded' }, undefined]
    },
  }
  let phase = 'initial'
  const run = (...args: string[]) => {
    if (args.includes('restart')) phase = 'replaced'
    if (args.includes('pvc/saved-factory-0')) return JSON.stringify({ metadata: { uid: phase } })
    return JSON.stringify({ spec: { replicas: 0, strategy: { type: 'Recreate' } } })
  }
  await expect(exercise(client, run)).rejects.toThrow(/PVC/)
  expect(keys).toHaveLength(4)
  expect(keys[0]).toEqual(keys[1])
  expect(keys[2]).toEqual(keys[3])
  expect(keys[0]).not.toBe(keys[2])
})
const profile = 'deploy/k3s/overlays/single-node-playit-provisioning'
describe.skipIf(spawnSync('kubectl', ['version', '--client']).status !== 0)(
  'empty world relay maintenance',
  () => {
    function render(relay: any) {
      const site = mkdtempSync(join(tmpdir(), 'relay-'))
      const patch = 'empty-world-relay-rollout.json'
      try {
        writeFileSync(join(site, 'relay.json'), JSON.stringify(relay))
        copyFileSync(join(profile, patch), join(site, patch))
        writeFileSync(
          join(site, 'kustomization.yaml'),
          'resources: [relay.json]\npatches:\n  - path: ' +
            patch +
            '\n    target: {kind: Deployment, name: astro-router-relay, namespace: astro-router}\n',
        )
        return spawnSync('kubectl', ['kustomize', site], { encoding: 'utf8' })
      } finally {
        rmSync(site, { recursive: true, force: true })
      }
    }
    function prepare() {
      const output = execFileSync('kubectl', ['kustomize', profile], { encoding: 'utf8' })
      const relays = parseAllDocuments(output)
        .map((doc) => doc.toJS())
        .filter((obj) => obj.kind === 'Deployment' && obj.metadata.name === 'astro-router-relay')
      expect(relays).toHaveLength(1)
      const [relay] = relays,
        spec = relay.spec
      expect(spec.replicas).toBe(1)
      expect(spec.strategy).toEqual({ type: 'Recreate' })
      expect(spec.template.spec.terminationGracePeriodSeconds).toBeUndefined()
      const c = spec.template.spec.containers[0]
      expect(c.env[0]).toEqual({ name: 'ROUTER_DYNAMIC_ROUTES_ENABLED', value: 'false' })
      spec.replicas = 2
      c.env[0].value = 'true'
      c.readinessProbe = { tcpSocket: { port: 8446 }, periodSeconds: 2 }
      return { relay, c }
    }
    it('only changes strategy and grace on prepared sites', () => {
      const { relay } = prepare()
      const result = render(relay)
      expect(result.status, result.stderr).toBe(0)
      relay.spec.strategy = { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } }
      relay.spec.template.spec.terminationGracePeriodSeconds = 3
      expect(parse(result.stdout)).toEqual(relay)
    })
    it('rejects unprepared sites', () => {
      const { relay, c } = prepare()
      for (const [field, key, value] of [
        [relay.spec, 'replicas', 1],
        [c.env[0], 'value', 'false'],
        [c.env[0], 'name', 'OTHER'],
        [c.readinessProbe.tcpSocket, 'port', 8445],
      ]) {
        const old = field[key]
        field[key] = value
        expect(render(relay).status).not.toBe(0)
        field[key] = old
      }
      delete c.readinessProbe
      expect(render(relay).status).not.toBe(0)
    }, 15000)
  },
)
