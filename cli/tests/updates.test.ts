import { expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkUpdates, notice } from '../src/updates.js'
import { releases } from '../src/releases.js'

const source = 'https://raw.githubusercontent.com/astroneer-cluster/astroneeer-cluster/main/cli/updates.json'
const npm = 'https://registry.npmjs.org/@mirolab%2Fastroctl/latest'
const registry = 'ghcr.io/astroneer-cluster/'
const old = 'sha256:' + 'a'.repeat(64)
const current = 'sha256:' + 'b'.repeat(64)
const inventory = {
  schema: 1,
  images: {
    'astro-api': { '0.2.0': current },
    'astro-router': { '0.2.0': old, '0.2.1': current },
    'astro-checker': { '0.2.0': current },
    'astroneer-game-server': { '0.1.0': current },
  },
}
const metadata = { name: '@mirolab/astroctl', version: '0.12.0' }
const get: typeof fetch = async (url) => Response.json(url === npm ? metadata : inventory)
function workload(namespace: string, name: string, images: Record<string, string>) {
  const containers = Object.entries(images).map(([name, image]) => ({ name, image }))
  return { metadata: { name, namespace }, spec: { replicas: 0, template: { spec: { containers } } } }
}

it('accepts the reviewed inventory and recognizes every image pinned by the Ubuntu installer', async () => {
  const setup = readFileSync('scripts/k3s/ubuntu-setup.sh', 'utf8')
  const { inventory } = await releases(true, async () => new Response(readFileSync('cli/updates.json')))
  expect(inventory).toBeDefined()
  for (const [name, versions] of Object.entries(inventory!.images)) {
    const variable = setup
      .split(/\r?\n/)
      .find((line) => line.endsWith('_IMAGE=' + registry + name))
      ?.split('_')[0]
    const pin = setup.match(new RegExp('^' + variable + '_DIGEST=(.*)$', 'm'))?.[1]
    const latest = Object.keys(versions)
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .at(-1)!
    expect(versions[latest], name).toBe(pin)
  }
})

it.each([
  ['0.1.0', 'sha256:6b148b5ba838d0c57c3ab7271c7a13bf2c32765582de23b67582b4abec56ed1e'],
  ['0.1.1', 'sha256:55a59f443cb8d54662f521f878364bf7031758b1a105d8dc1e06caeed7fe1144'],
])('offers the new game image for a server pinned to %s', async (installed, previous) => {
  const getRelease: typeof fetch = async (url) =>
    url === npm ? Response.json(metadata) : new Response(readFileSync('cli/updates.json'))
  const report = await checkUpdates('0.19.0', 'isolated', getRelease, async (args) =>
    JSON.stringify({
      items: args.includes('deployments')
        ? []
        : [workload('astro-servers', 'factory', { game: registry + 'astroneer-game-server@' + previous })],
    }),
  )
  expect(report.data.images).toMatchObject([{ installed, latest: '0.1.2', state: 'available' }])
})

it('recognizes the three service images installed by astroctl v0.8.0', async () => {
  const { inventory } = await releases(true, async () => new Response(readFileSync('cli/updates.json')))
  expect(inventory?.images['astro-api']['0.1.0']).toBe(
    'sha256:8250164e8e637541d823d44c3eaae2954268bd4fa63bce5477b0c325e14a4f3f',
  )
  expect(inventory?.images['astro-router']['0.1.0']).toBe(
    'sha256:4c3d9ded2c4d91861d5b213a3d3e1c4d8e498dd84238e2465665340c8cbc02e2',
  )
  expect(inventory?.images['astro-checker']['0.1.0']).toBe(
    'sha256:229737fccb670c651fa014bdbcd735bb067c91574a72f5cb5d1a9961aedca4df',
  )
})

it('checks only the public npm latest package without a context and compares numeric stable versions', async () => {
  const requests: unknown[] = []
  const report = await checkUpdates(
    '0.9.9',
    undefined,
    async (url, options) => {
      requests.push(url, options)
      return Response.json(metadata)
    },
    async () => {
      throw Error('no kubectl')
    },
  )
  expect(requests).toEqual([npm, { credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal) }])
  expect(report.data.cli).toMatchObject({ installed: '0.9.9', latest: '0.12.0', state: 'available' })
  expect(report.data.images).toEqual([])
  expect(report.text).toContain('npm install -g @mirolab/astroctl@latest')
  expect((await checkUpdates('1.0.0', undefined, get)).text).not.toContain('npm install')
})

it('compares both router roles and a stopped server using only scoped reads and approved digests', async () => {
  const calls: string[][] = []
  const report = await checkUpdates('0.12.0', 'private-context', get, async (args) => {
    calls.push(args)
    return JSON.stringify({
      items: args.includes('deployments')
        ? [
            workload('astro-router', 'astro-api', { api: registry + 'astro-api:v0.2.0' }),
            workload('astro-router', 'astro-router-control', { control: registry + 'astro-router@' + old }),
            workload('astro-router', 'astro-router-relay', { relay: registry + 'astro-router@' + current }),
          ]
        : [
            workload('astro-servers', 'factory', {
              checker: registry + 'astro-checker:v0.2.0',
              game: registry + 'astroneer-game-server:v0.1.0',
            }),
          ],
    })
  })
  expect(calls).toHaveLength(2)
  for (const args of calls) {
    expect(args.slice(0, 4)).toEqual(['--context', 'private-context', '--request-timeout=10s', 'get'])
    expect(args.slice(-2)).toEqual([
      '--namespace',
      args[4] === 'deployments' ? 'astro-router' : 'astro-servers',
    ])
  }
  expect(report.data.images.map((i) => i.state)).toEqual([
    'installed',
    'available',
    'installed',
    'installed',
    'installed',
  ])
  expect(report.data.images[1]).toMatchObject({ installed: '0.2.0', latest: '0.2.1', digest: current })
  expect(report.text).toContain('https://github.com/astroneer-cluster/astro-router/releases/tag/v0.2.1')
  expect(report.text).toContain(source)
  expect(report.text).toContain(current)
  expect(report.text).not.toContain('npm install')
})

it('checks interactively, keeps JSON and piped status clean, and skips ordinary game commands', () => {
  const home = mkdtempSync(join(tmpdir(), 'astroctl-interactive-'))
  try {
    const run = (tty: boolean, ...args: string[]) => {
      const preload = join(home, 'offline.mjs')
      writeFileSync(
        preload,
        `
        Object.defineProperty(process.stdout, 'isTTY', { value: ${tty} })
        globalThis.fetch = async url => {
          process.stderr.write('lookup\\n')
          return Response.json(url === '${npm}' ? {name: '@mirolab/astroctl', version: '999.0.0'} : ${JSON.stringify(inventory)})
        }
      `,
      )
      return spawnSync(process.execPath, ['--import', preload, 'dist/index.js', ...args], {
        encoding: 'utf8',
        env: { ...process.env, PATH: home, Path: home, ASTRONEER_HOME: home, ASTROCTL_LANG: 'ko' },
      })
    }
    const status = ['cluster', 'status', '--context', 'absent']
    expect(run(false, ...status).stderr).not.toContain('lookup')
    expect(run(true, 'status', 'factory').stderr).not.toContain('lookup')
    const structured = run(true, ...status, '--json')
    expect(structured.stderr).not.toContain('lookup')
    expect(JSON.parse(structured.stdout)).not.toHaveProperty('images')
    const interactive = run(true, ...status)
    expect(interactive.status).toBe(structured.status)
    expect(interactive.stdout).toContain('astroctl 업데이트가 있습니다')
    expect(interactive.stderr).toContain('lookup')
    const fresh = run(false, '--json', 'updates')
    expect(fresh.status).toBe(0)
    expect(JSON.parse(fresh.stdout).cli.state).toBe('available')
    expect(fresh.stderr.trim()).toBe('lookup')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}, 20_000)

it('never recommends an upgrade for a custom registry, unknown digest, or unreviewed newer tag', async () => {
  const report = await checkUpdates('0.12.0', 'test', get, async (args) =>
    JSON.stringify({
      items: args.includes('deployments')
        ? [
            workload('astro-router', 'astro-router-control', {
              control: registry + 'astro-router:v0.2.0@sha256:' + '0'.repeat(64),
            }),
            workload('astro-router', 'astro-router-relay', { relay: registry + 'astro-router:v1.0.0' }),
            workload('astro-router', 'astro-api', { api: 'private.example/SECRET/astro-api:v0.2.0' }),
          ]
        : [],
    }),
  )
  expect(report.data.images.map((i) => i.state)).toEqual(['unknown', 'unknown', 'unknown'])
  expect(JSON.stringify(report)).not.toContain('SECRET')
})

it('keeps independent results on network and permission failures and rejects invalid contexts', async () => {
  await expect(checkUpdates('0.12.0', '--bad', get)).rejects.toThrow(/context/)
  const report = await checkUpdates(
    '0.11.0',
    'test',
    async (url) => (url === npm ? Response.json(metadata) : new Response('SECRET', { status: 403 })),
    async () => {
      throw Error('forbidden SECRET')
    },
  )
  expect(report.data.cli.state).toBe('available')
  expect(report.data.errors).toHaveLength(2)
  expect(report.data.inventory).toBe('unavailable')
  expect(JSON.stringify(report)).not.toContain('SECRET')
})

it('rejects malformed, oversized and unstable metadata', async () => {
  for (const data of [
    { ...metadata, name: 'other' },
    { ...metadata, version: '0.13.0-rc' },
    { ...metadata, junk: 'x'.repeat(70_000) },
  ]) {
    expect((await checkUpdates('0.11.0', undefined, async () => Response.json(data))).data.cli.state).toBe(
      'unavailable',
    )
  }
  expect(
    (
      await releases(true, async () =>
        Response.json({ ...inventory, images: { ...inventory.images, unapproved: {} } }),
      )
    ).inventory,
  ).toBeUndefined()
})

it('caches only public release data, ignores stale or malformed files and tolerates offline status', async () => {
  const home = mkdtempSync(join(tmpdir(), 'astroctl-updates-'))
  const path = join(home, '.update-check.json')
  let calls = 0
  const lookup: typeof fetch = async (url) => {
    calls++
    return get(url)
  }
  try {
    const images = [
      {
        name: 'SECRET',
        component: 'astro-router' as const,
        container: 'relay',
        image: registry + 'astro-router@' + old,
      },
    ]
    expect(await notice(home, '0.12.0', images, lookup)).toContain('astroctl updates --context NAME')
    expect(readFileSync(path, 'utf8')).not.toContain('SECRET')
    expect(await notice(home, '0.12.0', [], lookup)).toBeUndefined()
    expect(calls).toBe(2)
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), checked: 1 }))
    expect(await notice(home, '0.11.0', [], lookup)).toContain('astroctl')
    expect(calls).toBe(4)
    writeFileSync(path, '{')
    expect(
      await notice(home, '0.12.0', [], async () => {
        throw Error('offline')
      }),
    ).toBeUndefined()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
