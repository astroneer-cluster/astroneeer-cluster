// Run from a committed checkout. Only this tool's disposable machine is managed.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function execute(command, args, input) {
  const archive = command === 'git'
  const result = spawnSync(command, args, {
    cwd: join(import.meta.dirname, '../../..'),
    input, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    stdio: [input ? 'pipe' : 'ignore', archive ? 'pipe' : 'inherit', 'inherit'],
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(`${command} ${args.at(-1)} failed (${result.status ?? result.signal})`)
  return result.stdout
}

export function manage(action, options = {}) {
  const { platform = process.platform, arch = process.arch, home = homedir(), exec = execute } = options
  const windows = platform === 'win32' && arch === 'x64'
  if (!windows && !(platform === 'darwin' && arch === 'arm64')) {
    throw Error('Unsupported host. Use Windows x64 with WSL 2 or Apple Silicon macOS with OrbStack.')
  }
  if (!['create', 'status', 'test', 'delete', 'run'].includes(action)) {
    throw Error('Usage: node scripts/k3s/tests/host.mjs create|status|test [--playit]|delete|run')
  }
  const { playitKey } = options
  if (playitKey !== undefined && (action !== 'test' || !/^[0-9a-f]{64}$/.test(playitKey))) {
    throw Error('Live testing requires test --playit and a 64-character lowercase hexadecimal test key.')
  }
  const state = join(home, '.astroneer-k3s-test')
  const creating = action === 'create' || action === 'run'
  if (creating && existsSync(state)) throw Error('A test environment already exists. Use status or delete first.')
  if (!creating && !existsSync(state)) throw Error('No test environment. Run create first.')
  const name = creating ? 'astro-test-' + randomBytes(6).toString('hex') : readFileSync(state, 'utf8')
  if (!/^astro-test-[a-f0-9]{12}$/.test(name)) throw Error('Invalid test environment name.')
  const guest = readFileSync(join(import.meta.dirname, 'host-guest.sh'))
  const tool = windows ? 'wsl.exe' : 'orb'
  const invoke = (args, input) => exec(tool, args, input)
  const inside = (args, input, root = false) => {
    const prefix = windows
      ? ['-d', name, '-u', root ? 'root' : 'astrotest', '--cd', '/', '--exec']
      : ['-m', name]
    return invoke([...prefix, ...args], input)
  }
  const step = (operation, root) => inside(['bash', '-s', '--', name, arch, operation], guest, root)
  console.log(`${tool}: ${name} (${action})`)
  if (creating) {
    writeFileSync(state, name, { flag: 'wx', mode: 0o600 })
    if (windows) {
      invoke(['--install', 'Ubuntu-24.04', '--name', name, '--no-launch', '--web-download'])
      step('bootstrap', true)
      invoke(['--terminate', name])
    } else {
      invoke(['create', '--arch', 'arm64', 'ubuntu:noble', name])
    }
    step('create')
  }
  // Keep this distribution alive across separate WSL commands, including the archive transfer.
  const keeper = windows && exec === execute && ['test', 'run'].includes(action)
    ? spawn(tool, ['-d', name, '-u', 'astrotest', '--exec', '/bin/sleep', 'infinity'], { windowsHide: true, stdio: 'ignore' })
    : undefined
  try {
    if (action === 'status') step('status')
    if (action === 'test' || action === 'run') {
      step('prepare')
      const revision = exec('git', ['rev-parse', 'HEAD']).toString().trim()
      console.log(`Testing committed revision ${revision}`)
      const source = exec('git', ['archive', '--format=tar', revision])
      inside(['tar', '-xf', '-', '-C', '/tmp/astro-source'], source)
      if (playitKey) {
        inside(['bash', '/tmp/astro-source/scripts/k3s/tests/test-host-site.sh', arch, 'playit'], Buffer.from(playitKey + '\n'))
      } else {
        step('test')
      }
    }
    if (action === 'delete' || action === 'run') {
      step('uninstall')
      if (windows) invoke(['--unregister', name])
      else invoke(['delete', name], Buffer.from('y\n'))
      unlinkSync(state)
    }
  } finally {
    keeper?.kill()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [action, flag, extra] = process.argv.slice(2)
    if (extra || (flag && flag !== '--playit')) throw Error('Only test accepts the optional --playit flag.')
    const playitKey = flag === '--playit' ? process.env.ASTRO_TEST_PLAYIT_KEY ?? '' : undefined
    delete process.env.ASTRO_TEST_PLAYIT_KEY
    manage(action, { playitKey })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
