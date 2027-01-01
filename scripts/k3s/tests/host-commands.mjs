import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { manage } from './host.mjs'

function fixture(t, platform, arch) {
  const home = mkdtempSync(join(tmpdir(), 'astro-host-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const calls = []
  const run = (action, failAt, playitKey) => manage(action, {
    platform, arch, home, playitKey,
    exec(command, args, input) {
      const operation = args.at(-1)
      calls.push({ command, args, input })
      if (operation === failAt) throw Error('simulated failure')
      return Buffer.from('fixture')
    },
  })
  return { run, calls, home }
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

test('cleanup accepts an empty preflight directory but retains a partial K3s installation', t => {
  const { home } = fixture(t, 'darwin', 'arm64')
  const name = 'astro-test-000000000000'
  mkdirSync(join(home, '.astroneer/setup'), { recursive: true })
  writeFileSync(join(home, 'marker'), name)
  const guest = readFileSync(join(import.meta.dirname, 'host-guest.sh'), 'utf8')
    .replace('/etc/astroneer-k3s-test', '$HOME/marker')
    .replaceAll(/\/(etc|usr|var)\//g, '$HOME/$1/')
  const cleanup = () => spawnSync('bash', ['-s', '--', name, 'arm64', 'uninstall'], {
    env: { HOME: home, PATH: process.env.PATH },
    input: 'id() { echo 1000; }; sudo() { return 1; };\n' + guest,
    encoding: 'utf8',
  })
  const result = cleanup()
  assert.equal(result.status, 0, result.stderr)
  mkdirSync(join(home, 'etc/rancher/k3s'), { recursive: true })
  assert.notEqual(cleanup().status, 0)
  writeFileSync(join(home, 'marker'), 'another-machine')
  assert.match(cleanup().stderr, /ownership check failed/)
})

test('unsupported hosts never invoke a machine command', t => {
  for (const [platform, arch] of [['linux', 'x64'], ['darwin', 'x64'], ['win32', 'arm64']]) {
    const { run, calls } = fixture(t, platform, arch)
    assert.throws(() => run('run'), /Unsupported/)
    assert.equal(calls.length, 0)
  }
})

test('live testing needs an explicit test key and sends it only through guest stdin', t => {
  const { run, calls } = fixture(t, 'darwin', 'arm64')
  run('create')
  assert.throws(() => run('test', undefined, 'invalid'), /test key/)
  const key = '1'.repeat(64)
  run('test', undefined, key)
  assert.ok(calls.every(c => !c.args.join(' ').includes(key)))
  assert.equal(calls.at(-1).args.at(-1), 'playit')
  assert.equal(calls.at(-1).input.toString().trim(), key)
})

test('an invalid ownership record cannot target another machine', t => {
  const { run, calls, home } = fixture(t, 'win32', 'x64')
  writeFileSync(join(home, '.astroneer-k3s-test'), 'Ubuntu-24.04')
  assert.throws(() => run('delete'), /Invalid test/)
  assert.equal(calls.length, 0)
})
