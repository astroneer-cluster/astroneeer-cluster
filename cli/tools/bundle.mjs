import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// Use a reviewed list so a local overlay, backup or private file cannot enter the archive by discovery.
const paths = JSON.parse(readFileSync('cli/assets.json', 'utf8'))
for (const dir of ['bundle', 'dist']) rmSync(dir, { recursive: true, force: true })
for (const path of paths) {
  if (
    (path !== 'cli/updates.json' && !/^(deploy\/k3s\/|scripts\/k3s\/|docs\/)[a-z0-9._/-]+$/i.test(path)) ||
    path.includes('..') ||
    path.includes('/site/') ||
    !lstatSync(path).isFile() ||
    realpathSync(path) !== resolve(path)
  )
    throw Error('Unexpected package asset: ' + path)
  const target = join('bundle', path)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(path, target)
}
// The in-cluster admission guard and operator CLI must use the same policy.
const guard = 'deploy/k3s/base/provisioning/'
copyFileSync(guard + 'inventory.ts', 'cli/src/inventory-pool.ts')
writeFileSync(
  'cli/src/admission-policy.ts',
  readFileSync(guard + 'admission-policy.ts', 'utf8').replace("'./inventory.ts'", "'./inventory-pool.js'"),
)
