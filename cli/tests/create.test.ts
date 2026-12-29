import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const command = ['dist/index.js', 'create', 'moon']
const env = { ...process.env, ASTROCTL_LANG: 'en' }

it('ships the same installer as the distribution and explains the two creation paths', () => {
  const help = execFileSync(process.execPath, [...command, '--help'], { env, encoding: 'utf8' })
  expect(help).toContain('--context')
  const path = 'scripts/k3s/ubuntu-setup.sh'
  expect(existsSync('bundle/' + path)).toBe(true)
  expect(readFileSync('bundle/' + path).equals(readFileSync(path))).toBe(true)
})

it.each([[], ['--json'], ['--wait'], ['--timeout', '5'], ['--key', 'retry']])(
  'rejects a noninteractive or conflicting installer request before contacting the API',
  (...options) => {
    const result = spawnSync(process.execPath, [...command, '--context', 'astroneer', ...options], {
      env,
      encoding: 'utf8',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('interactive')
  },
)

it.runIf(process.platform === 'linux' && process.getuid?.() !== 0)(
  'passes an interactive request to the packaged installer and rejects a wrong context',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'astroctl-create-test-'))
    try {
      const setup = join(home, '.astroneer/setup')
      mkdirSync(setup, { recursive: true })
      writeFileSync(join(setup, 'servers.env'), 'SERVER_COUNT=1\n')
      const result = spawnSync(
        'script',
        ['-qec', 'node dist/index.js create moon --context wrong-context', '/dev/null'],
        {
          env: { ...env, HOME: home, ASTRONEER_HOME: join(home, '.astroneer') },
          encoding: 'utf8',
        },
      )
      expect(result.status).toBe(1)
      expect(result.stdout).toContain('saved server IDs and K3s context')
      expect(readFileSync(join(setup, 'servers.env'), 'utf8')).toBe('SERVER_COUNT=1\n')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  },
)
