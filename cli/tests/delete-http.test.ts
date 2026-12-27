import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { operator } from '../src/delete-kube.js'
import { kubectl } from '../src/world-pod.js'

it.skipIf(spawnSync('kubectl', ['version', '--client']).status !== 0)(
  'sends UID and version in the actual kubectl DELETE body',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'astroctl-delete-http-'))
    const config = join(dir, 'config')
    const requests: unknown[] = []
    const http = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const part of req) chunks.push(part)
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ method: req.method, path: req.url?.split('?')[0], body })
      res.writeHead(req.method === 'DELETE' ? 200 : 404, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          kind: 'Status',
          apiVersion: 'v1',
          ...(req.method === 'DELETE'
            ? { status: 'Success' }
            : { status: 'Failure', reason: 'NotFound', code: 404 }),
        }),
      )
    })
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    try {
      const address = http.address()
      if (!address || typeof address === 'string') throw Error('missing loopback address')
      writeFileSync(
        config,
        JSON.stringify({
          apiVersion: 'v1',
          kind: 'Config',
          clusters: [{ name: 'mock', cluster: { server: 'http://127.0.0.1:' + address.port } }],
          contexts: [{ name: 'mock', context: { cluster: 'mock', user: 'mock' } }],
          users: [{ name: 'mock', user: {} }],
          'current-context': 'mock',
        }),
        { mode: 0o600 },
      )
      // Only the raw DELETE needs real kubectl. The follow-up GET would require API discovery.
      const kube = operator(
        'mock',
        (args, opts) =>
          args.includes('get')
            ? Promise.resolve({ code: 0, stdout: '' })
            : kubectl(['--kubeconfig', config, ...args], opts),
        async () => {},
      )
      const metadata = { name: 'test', namespace: 'astro-servers', uid: 'test-uid', resourceVersion: '99' }
      await kube.remove('services', { metadata })
      expect(requests[0]).toEqual({
        method: 'DELETE',
        path: '/api/v1/namespaces/astro-servers/services/test',
        body: JSON.stringify({
          apiVersion: 'v1',
          kind: 'DeleteOptions',
          preconditions: { uid: 'test-uid', resourceVersion: '99' },
        }),
      })
    } finally {
      http.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
  20_000,
)
