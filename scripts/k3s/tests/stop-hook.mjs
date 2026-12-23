// Linux only. Run the same immutable hook against simulated children of this process.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const dir = mkdtempSync(join(tmpdir(), 'stop-hook-'))
const hook = fileURLToPath(new URL('../../../deploy/k3s/base/stop-game.ts', import.meta.url))
const children = []
function stop(parent = process.pid, success = true) {
  const child = spawnSync(
    process.env.DENO_BIN,
    [
      'run',
      '--no-config',
      '--no-lock',
      '--cached-only',
      '--no-prompt',
      '--allow-read=/proc',
      '--allow-ffi',
      join(dir, 'test.ts'),
      String(parent),
    ],
    { encoding: 'utf8', timeout: 10000 },
  )
  if (success) assert.equal(child.status, 0, child.stderr)
  else {
    assert.notEqual(child.status, 0)
    assert.match(child.stderr, /Multiple launcher/)
  }
}
async function launcher(...args) {
  const child = spawn(
    '/bin/bash',
    ['-c', 'exec -a python3 /bin/bash AstroTuxLauncher.py "$@"', 'stub', ...args],
    { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  children.push(child)
  await once(child.stdout, 'data')
  return child
}
try {
  writeFileSync(
    join(dir, 'test.ts'),
    'import {stop} from ' + JSON.stringify(hook) + '; stop(Number(Deno.args[0]))',
  )
  writeFileSync(
    join(dir, 'AstroTuxLauncher.py'),
    "trap 'while [ ! -f release ]; do sleep .01; done; exit 0' INT\necho ready\nwhile :; do sleep .01; done\n",
  )
  const one = await launcher('start')
  const other = await launcher('start', '--help')
  stop(one.pid)
  stop()
  assert.equal(one.exitCode, null)
  writeFileSync(join(dir, 'release'), '')
  assert.deepEqual(await once(one, 'exit'), [0, null])
  stop()
  assert.equal(other.exitCode, null)
  const a = await launcher('start'),
    b = await launcher('start')
  stop(process.pid, false)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(a.exitCode, null)
  assert.equal(b.exitCode, null)
  console.log(
    'Verified exact launcher, wrong parent, absent launcher and ambiguous children with Linux pidfds',
  )
} finally {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  rmSync(dir, { force: true, recursive: true })
}
