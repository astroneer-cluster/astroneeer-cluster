import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

export const npmSource = 'https://registry.npmjs.org/@mirolab%2Fastroctl/latest'
export const imageSource =
  'https://raw.githubusercontent.com/astroneer-cluster/astroneeer-cluster/main/cli/updates.json'

const limit = 64 * 1024
const ttl = 6 * 60 * 60 * 1000
export const version = z.string().regex(/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/)
const npm = z.object({ name: z.literal('@mirolab/astroctl'), version })
const history = z
  .record(version, z.string().regex(/^sha256:[0-9a-f]{64}$/))
  .refine(
    (entries) =>
      Object.keys(entries).length > 0 && new Set(Object.values(entries)).size === Object.keys(entries).length,
  )
const inventory = z.strictObject({
  schema: z.literal(1),
  images: z.strictObject({
    'astro-api': history,
    'astro-router': history,
    'astro-checker': history,
    'astroneer-game-server': history,
  }),
})
export type Inventory = z.infer<typeof inventory>

// Never forward API credentials or kubectl output to either public endpoint.
async function read(url: string, get: typeof fetch, timeout: number) {
  try {
    const response = await get(url, {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      return
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        return
      }
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    return undefined
  }
}

export async function releases(images: boolean, get: typeof fetch, timeout = 5000) {
  const [cli, data] = await Promise.all([
    read(npmSource, get, timeout),
    images ? read(imageSource, get, timeout) : undefined,
  ])
  return { latest: npm.safeParse(cli).data?.version, inventory: inventory.safeParse(data).data }
}

// Only automatic checks may reuse a cached response. Recompare the live workload templates every time.
export async function cachedReleases(home: string, get: typeof fetch) {
  const path = join(home, '.update-check.json')
  try {
    const info = lstatSync(path)
    if (info.isFile() && info.size <= limit + 1024) {
      const cached = z
        .strictObject({ checked: z.number(), latest: version, inventory })
        .parse(JSON.parse(readFileSync(path, 'utf8')))
      const age = Date.now() - cached.checked
      if (age >= 0 && age < ttl) return cached
    }
  } catch {}
  const result = await releases(true, get, 1500)
  if (result.latest && result.inventory) {
    try {
      mkdirSync(home, { recursive: true, mode: 0o700 })
      const temp = path + '.' + process.pid
      writeFileSync(temp, JSON.stringify({ checked: Date.now(), ...result }), { mode: 0o600, flag: 'wx' })
      try {
        renameSync(temp, path)
      } finally {
        rmSync(temp, { force: true })
      }
    } catch {}
  }
  return result
}
