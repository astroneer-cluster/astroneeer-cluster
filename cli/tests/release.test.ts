import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { awaitRegistry } from '../tools/registry.mjs'

import { createHash } from 'node:crypto'
const digest = 'sha512-' + createHash('sha512').update('tested release').digest('base64')
const tarball = 'https://registry.npmjs.org/@mirolab/astroctl/-/astroctl-0.1.0.tgz'
const metadata = (latest = '0.1.0', integrity = digest) =>
  Response.json({ 'dist-tags': { latest }, versions: { '0.1.0': { dist: { integrity, tarball } } } })

it('attaches an Ubuntu installer that installs the released version', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(readFileSync('scripts/k3s/ubuntu-setup.sh', 'utf8')).toContain(`\nASTROCTL_VERSION='${version}'\n`)
})

it('waits through initial 404s and a placeholder tag for the exact public release', async () => {
  const responses = [
    new Response(null, { status: 404 }),
    metadata('0.0.0-stage'),
    metadata(),
    new Response(null, { status: 404 }),
    metadata(),
    new Response('tested release'),
  ]
  let elapsed = 0
  const result = await awaitRegistry(
    '0.1.0',
    digest,
    async () => responses.shift()!,
    async (ms: number) => {
      elapsed += ms
    },
  )
  expect(result).toBe(digest)
  expect(elapsed).toBeGreaterThan(0)
})

it('blocks installation of a changed public download even if metadata matches', async () => {
  await expect(
    awaitRegistry('0.1.0', digest, async (url: string) =>
      url === tarball ? new Response('changed') : metadata(),
    ),
  ).rejects.toThrow(/archive integrity/)
})

it('stops immediately when npm reports a different archive', async () => {
  await expect(
    awaitRegistry(
      '0.1.0',
      digest,
      async () => metadata('0.1.0', 'sha512-other'),
      async () => {
        throw Error('must not retry a mismatch')
      },
    ),
  ).rejects.toThrow(/integrity/)
})

it('survives processing delays over one minute but ends on persistent absence', async () => {
  let elapsed = 0
  await expect(
    awaitRegistry(
      '0.1.0',
      digest,
      async () => new Response(null, { status: 404 }),
      async (ms: number) => {
        elapsed += ms
      },
    ),
  ).rejects.toThrow(/verification/i)
  expect(elapsed).toBeGreaterThan(60000)
  expect(elapsed).toBeLessThanOrEqual(600000)
})
