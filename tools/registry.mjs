import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const registry = 'https://registry.npmjs.org'
const digest = (bytes) => 'sha512-' + createHash('sha512').update(bytes).digest('base64')

async function available(url, request) {
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (response.status === 404 || response.status === 429 || response.status >= 500) return
  if (!response.ok) throw Error('Registry HTTP ' + response.status)
  return response
}

export async function awaitRegistry(version, expected, request = fetch, delay = sleep) {
  const deadline = Date.now() + 600000
  const tarball = registry + '/@mirolab/astroctl/-/astroctl-' + version + '.tgz'
  for (let attempt = 0; attempt <= 60; attempt++) {
    const doc = await available(registry + '/@mirolab%2fastroctl', request)
    const meta = await doc?.json()
    const dist = meta?.versions?.[version]?.dist
    if (dist && dist.integrity !== expected) throw Error('Registry integrity mismatch')
    if (dist && meta['dist-tags']?.latest === version) {
      if (dist.tarball !== tarball) throw Error('Unexpected registry tarball URL')
      const archive = await available(tarball, request)
      if (archive) {
        const actual = digest(Buffer.from(await archive.arrayBuffer()))
        if (actual !== expected) throw Error('Downloaded archive integrity mismatch')
        return actual
      }
    }
    if (attempt === 60 || Date.now() >= deadline) break
    console.log('Waiting for the public npm version, latest tag and archive…')
    await delay(Math.min(10000, deadline - Date.now()))
  }
  throw Error(
    'Registry verification timed out. Retry verification with the original run ID. Do not publish again.',
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [version, path] = process.argv.slice(2)
  const expected = digest(readFileSync(path))
  console.log('Verified public release', version, await awaitRegistry(version, expected))
}
