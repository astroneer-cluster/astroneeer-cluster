import { spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { Terminal, approveDeletion, gameReport, operationReport } from '../src/terminal.js'

afterEach(() => vi.useRealTimers())

it('updates a single active line, preserves the completed steps and stops the timer', () => {
  vi.useFakeTimers()
  const stream = new PassThrough()
  let output = ''
  stream.on('data', (chunk) => (output += chunk))
  const terminal = new Terminal(stream, true, false)
  terminal.step('Backup')
  vi.advanceTimersByTime(2100)
  expect(output).toContain('00:02')
  terminal.step('Verification')
  terminal.finish()
  expect(output).toContain('✓ Backup')
  expect(output).toContain('✓ Verification')
  expect(output).not.toContain('\x1b[32m')
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(2000)
  expect(output.endsWith('\n')).toBe(true)
})

it('does not show terminal controls or fake successes on errors and plain output', () => {
  const stream = new PassThrough()
  let output = ''
  stream.on('data', (chunk) => (output += chunk))
  const terminal = new Terminal(stream, false, false)
  terminal.step('Check')
  terminal.step('Remove')
  terminal.finish(false)
  expect(output).not.toMatch(/\x1b|\r|✓/)
  expect(output).toContain('Remove')
})

it.each([
  ['\n', false],
  ['n\n', false],
  ['y\nSERVER\n', false],
  ['y\nmoon \n', false],
  ['y\n', false],
  ['y\nmoon\n', true],
] as const)('requires both approvals and an exact ID for %j', async (answer, allowed) => {
  const input = new PassThrough()
  const output = new PassThrough()
  const prompt = approveDeletion('moon', input, output)
  input.end(answer)
  expect(await prompt).toBe(allowed)
})

it('keeps the preview and option validation available to scripts', () => {
  const cmd = ['dist/index.js', 'delete', 'moon', '--context', 'astroneer']
  const env = { ...process.env, ASTROCTL_LANG: 'en' }
  const help = spawnSync(process.execPath, [...cmd, '--help'], { encoding: 'utf8', env })
  expect(help.stdout).toContain('--preview')
  const denied = spawnSync(
    process.execPath,
    [...cmd, '--preview', '--apply', '--maintenance', '--confirm', 'moon'],
    {
      encoding: 'utf8',
      env,
    },
  )
  expect(denied.status).toBe(1)
  expect(denied.stderr).toContain('--preview')
  expect(denied.stderr).not.toMatch(/\x1b|\r/)
})

it('keeps active saves, player IDs and the follow command visible without terminal injection', () => {
  const saves = gameReport({
    active_save_name: 'Alpha',
    game_list: [
      { name: 'Alpha', date: 'today', creative_mode: false, glitchwalkers_save: false, megatech_save: false },
    ],
  })
  expect(saves).toContain('Alpha')
  expect(saves).toContain('today')
  const players = gameReport([{ name: 'test\x1b[2J', id: '123', category: 'admin' }])
  expect(players).not.toContain('\x1b')
  expect(players).toContain('123')
  const receipt = {
    server_id: 'moon',
    operation_id: 'router-12345678-abcd-1234-9876-123456789abc',
    state: 'queued',
    action: 'start',
    reason: null,
  } as const
  expect(operationReport(receipt)).toContain('astroctl operation moon ' + receipt.operation_id + ' --wait')
  expect(operationReport({ ...receipt, state: 'succeeded' })).not.toContain('--wait')
})

it.runIf(process.platform === 'linux')(
  'opens the interactive browser, runs a single read and keeps JSON free of terminal output',
  () => {
    const env = { ...process.env, ASTROCTL_LANG: 'en', TERM: 'xterm', NO_COLOR: '1' }
    const run = (command: string, input = '') =>
      spawnSync('script', ['-qec', command, '/dev/null'], { env, input, encoding: 'utf8', timeout: 5000 })
    const session = run('node dist/index.js', 'cluster\nexplain\ny\n')
    expect(session.status).toBe(0)
    expect(session.stdout).toContain('astroctl cluster explain')
    expect(session.stdout).toContain('00:00')
    expect(session.stdout).not.toContain('\x1b[32m')
    const json = run('node dist/index.js --json cluster explain')
    expect(json.status).toBe(0)
    expect(JSON.parse(json.stdout).source).toBe('guide')
  },
)
