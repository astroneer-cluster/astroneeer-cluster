import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { manage } from './host.mjs'

function fixture(t, platform, arch) {
  const home = mkdtempSync(join(tmpdir(), 'astro-host-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const calls = []
  const run = (action, failAt) => manage(action, {
    platform, arch, home,
    exec(command, args, input) {
      const operation = args.at(-1)
      calls.push({ command, args, input })
      if (operation === failAt) throw Error('simulated failure')
      return Buffer.from('fixture')
    },
  })
  return { run, calls }
}

test('Windows provisions only a uniquely named Ubuntu WSL distribution', t => {
  const { run, calls } = fixture(t, 'win32', 'x64')
  run('create')
  const create = calls[0]
  assert.equal(create.command, 'wsl.exe')
  const name = create.args[create.args.indexOf('--name') + 1]
  assert.match(name, /^astro-test-[a-f0-9]{12}$/)
  assert.ok(create.args.includes('Ubuntu-24.04'))
  assert.throws(() => run('create'), /already/)
  run('status')
  run('test')
  run('delete')
  assert.ok(calls.filter(c => c.command === 'wsl.exe').every(c => c.args.includes(name)))
  assert.ok(calls.some(c => c.args.includes('uninstall')))
  assert.deepEqual(calls.at(-1).args, ['--unregister', name])
  assert.throws(() => run('delete'), /No test/)
})

test('Apple Silicon uses a Noble ARM64 machine and cleans up after success', t => {
  const { run, calls } = fixture(t, 'darwin', 'arm64')
  run('run')
  const name = calls[0].args.at(-1)
  assert.deepEqual(calls[0].args, ['create', '--arch', 'arm64', 'ubuntu:noble', name])
  assert.ok(calls.some(c => c.args.includes('test')))
  assert.deepEqual(calls.at(-1).args, ['delete', name])
  assert.throws(() => run('status'), /No test/)
})

test('test failure retains the machine and failed cleanup prevents deletion', t => {
  const { run, calls } = fixture(t, 'win32', 'x64')
  assert.throws(() => run('run', 'test'), /simulated/)
  assert.throws(() => run('delete', 'uninstall'), /simulated/)
  assert.ok(!calls.some(c => c.args.includes('--unregister')))
  run('delete')
})

test('unsupported hosts never invoke a machine command', t => {
  for (const [platform, arch] of [['linux', 'x64'], ['darwin', 'x64'], ['win32', 'arm64']]) {
    const { run, calls } = fixture(t, platform, arch)
    assert.throws(() => run('run'), /Unsupported/)
    assert.equal(calls.length, 0)
  }
})
