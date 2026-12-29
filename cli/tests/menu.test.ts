import { Command, Option } from 'commander'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { menu } from '../src/menu.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function program() {
  const root = new Command('astroctl')
  root.command('list').description('List games')
  root
    .command('create <server>')
    .option('--wait')
    .option('--timeout <seconds>')
    .option('--key <key>')
    .option('--context <name>')
  root.command('capabilities', { hidden: true })
  root.command('gateway-sources', { hidden: true })
  root.command('lab')
  root
    .command('delete <server>')
    .requiredOption('--context <name>')
    .option('--apply')
    .option('--maintenance')
    .option('--confirm <server>')
    .option('--preview')
  const world = root.command('world')
  world
    .command('create <server> <name>')
    .addOption(new Option('--mode <mode>').choices(['standard', 'megatech']).default('standard'))
    .option('--wait')
  root
    .command('restore <server>')
    .requiredOption('--context <name>')
    .option('--file <path>')
    .option('--apply')
    .option('--snapshot <name>')
    .option('--claim <name>')
    .option('--with-settings')
  root
    .command('backup <server>')
    .requiredOption('--context <name>')
    .option('--file <path>')
    .option('--apply')
    .option('--snapshot <name>')
    .option('--snapshot-class <name>')
    .option('--no-save')
  root.command('auth').command('login').requiredOption('--url <origin>').requiredOption('--token-file <path>')
  return root
}

async function answer(input: string[], language = 'en') {
  vi.stubEnv('ASTROCTL_LANG', language)
  const output = Object.assign(new PassThrough(), { rows: 10 })
  let transcript = ''
  output.on('data', (part) => (transcript += part))
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(
    Readable.from(input.map((value) => value + '\n')) as typeof process.stdin,
  )
  vi.spyOn(process, 'stderr', 'get').mockReturnValue(output as unknown as typeof process.stderr)
  const cli = program()
  const action = vi.fn()
  cli.commands[0].action(action)
  const args = await menu(cli)
  expect(action).not.toHaveBeenCalled()
  return { args, transcript }
}

it('lists only public commands and returns a single confirmed argument vector', async () => {
  const { args, transcript } = await answer(['1', 'y'])
  expect(args).toEqual(['list'])
  expect(transcript).toContain('List games')
  expect(transcript).not.toMatch(/capabilities|gateway-sources|lab/)
  expect(transcript).toContain('astroctl list')
})

it('pages through commands with stable selection numbers', async () => {
  const { args, transcript } = await answer(['>', '<', '1', 'y'])
  expect(args).toEqual(['list'])
  expect(transcript).toContain('2/2')
  expect(transcript).toContain('7. auth')
})

it('allows backtracking and offers the command help without invoking its handler', async () => {
  const { args } = await answer(['world', '0', 'delete', '?'])
  expect(args).toEqual(['delete', '--help'])
})

it('offers the read-only delete option without passing execution flags', async () => {
  const { args, transcript } = await answer(['delete', 'moon', 'astroneer', '--preview', '', 'y'])
  expect(args).toEqual(['delete', 'moon', '--context', 'astroneer', '--preview'])
  expect(transcript).not.toMatch(/--confirm|--maintenance|--apply/)
})

it('keeps spaces and shell punctuation inside one argument and checks declared choices', async () => {
  const { args, transcript } = await answer([
    'world',
    'create',
    'moon',
    'my world; test',
    '1',
    'invalid',
    '2',
    '',
    'y',
  ])
  expect(args).toEqual(['world', 'create', 'moon', 'my world; test', '--wait', '--mode', 'megatech'])
  expect(transcript).toContain("'my world; test'")
  expect(transcript).toContain('standard')
  expect(transcript).toContain('megatech')
})

it('defaults to a preview and rejects positional and option injection', async () => {
  const { args } = await answer([
    'restore',
    '--apply',
    'moon',
    '--apply',
    'astroneer',
    '--file',
    '/some world.tar.gz',
    '',
    'y',
  ])
  expect(args).toEqual(['restore', 'moon', '--context', 'astroneer', '--file', '/some world.tar.gz'])
})

it('waits by default but excludes API switches for installer creation', async () => {
  const { args, transcript } = await answer(['create', 'moon', '1', 'astroneer', 'y'])
  expect(args).toEqual(['create', 'moon', '--context', 'astroneer'])
  expect(transcript).not.toContain('--key')
  expect((await answer(['create', 'moon', '2', '', 'y'])).args).toEqual(['create', 'moon', '--wait'])
})

it('accepts only explicit --apply and honors cancellation at review', async () => {
  expect(
    (await answer(['restore', 'moon', 'astroneer', '1', 'file.tar.gz', '--apply', '', 'n'])).args,
  ).toBeUndefined()
  expect(
    (await answer(['restore', 'moon', 'astroneer', '1', 'file.tar.gz', '--apply', '', 'y'])).args,
  ).toEqual(['restore', 'moon', '--context', 'astroneer', '--file', 'file.tar.gz', '--apply'])
})

it('requires a snapshot and a new claim, with no archive options, for CSI restore', async () => {
  const { args, transcript } = await answer([
    'restore',
    'moon',
    'astroneer',
    '2',
    'my-snapshot',
    'new-claim',
    '',
    'y',
  ])
  expect(args).toEqual([
    'restore',
    'moon',
    '--context',
    'astroneer',
    '--snapshot',
    'my-snapshot',
    '--claim',
    'new-claim',
  ])
  expect(transcript).not.toContain('--with-settings')
  expect((await answer(['restore', 'moon', 'astroneer', '2', 'my-snapshot'])).args).toBeUndefined()
})

it('keeps a normal backup as the default and prompts for both CSI values when chosen', async () => {
  expect((await answer(['backup', 'moon', 'astroneer', '', '', 'y'])).args).toEqual([
    'backup',
    'moon',
    '--context',
    'astroneer',
  ])
  const { args, transcript } = await answer(['backup', 'moon', 'astroneer', '2', 'snap', 'class', '', 'y'])
  expect(args).toEqual([
    'backup',
    'moon',
    '--context',
    'astroneer',
    '--snapshot',
    'snap',
    '--snapshot-class',
    'class',
  ])
  expect(transcript).not.toContain('--no-save')
})

it.each([[], ['q'], ['list', ''], ['delete', 'moon'], ['delete', ':quit']])(
  'cancels on EOF, quit or missing approval',
  async (...input) => {
    expect((await answer(input)).args).toBeUndefined()
  },
)

it.each([
  ['ko', '명령'],
  ['ja', 'コマンド'],
])('localizes menus in %s', async (language, word) => {
  expect((await answer(['q'], language)).transcript).toContain(word)
})
