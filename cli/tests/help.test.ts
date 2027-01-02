import { afterAll, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { language } from '../src/language.js'

const emptyHome = mkdtempSync(join(tmpdir(), 'astroctl-empty-'))
afterAll(() => rmSync(emptyHome, { recursive: true, force: true }))

const help = (env: Record<string, string>, ...args: string[]) => {
  const { ASTROCTL_LANG, LC_ALL, LC_MESSAGES, LANG, ...rest } = process.env
  return execFileSync(process.execPath, ['dist/index.js', ...args, '--help'], {
    encoding: 'utf8',
    env: { ...rest, ASTRONEER_HOME: emptyHome, ...env },
  })
}

it.each([
  [{ LANG: 'ko_KR.UTF-8' }, 'ko'],
  [{ LANG: 'ja_JP.UTF-8' }, 'ja'],
  [{ LANG: 'ja' }, 'ja'],
  [{ LANG: 'en_US.UTF-8' }, 'en'],
  [{ LANG: 'fr_FR.UTF-8' }, 'en'],
  [{ LANG: 'C.UTF-8' }, 'en'],
  [{ LANG: 'constructor' }, 'en'],
  [{ LC_ALL: 'C', LANG: 'ko_KR.UTF-8' }, 'en'],
  [{ LC_MESSAGES: 'ja_JP.UTF-8', LANG: 'ko_KR.UTF-8' }, 'ja'],
  [{ LC_ALL: '', LANG: 'ko_KR.UTF-8' }, 'ko'],
  [{ ASTROCTL_LANG: 'ko', LC_ALL: 'en_US.UTF-8' }, 'ko'],
  [{ ASTROCTL_LANG: 'JP', LANG: 'ko_KR.UTF-8' }, 'ja'],
  [{ ASTROCTL_LANG: 'kr' }, 'ko'],
  [{ ASTROCTL_LANG: 'JA_jp.UTF-8' }, 'ja'],
  [{ ASTROCTL_LANG: 'fr', LANG: 'ko_KR.UTF-8' }, 'en'],
  [{ LANG: 'kr_NG.UTF-8' }, 'en'],
])('selects the help language from %j', (env, expected) => {
  expect(language(env, () => 'ja-JP')).toBe(expected)
})

it('uses the system language when no variable is set, as on Windows', () => {
  expect(language({}, () => 'ko-KR')).toBe('ko')
  expect(language({}, () => 'de-DE')).toBe('en')
})

it('selects help and errors from the installation home without evaluating other settings', () => {
  const root = mkdtempSync(join(tmpdir(), 'astroctl-language-'))
  try {
    const home = join(root, '.astroneer')
    const other = join(root, 'another site')
    mkdirSync(home)
    mkdirSync(other)
    const settings = join(home, '.env')
    const marker = join(root, 'unexpected')
    writeFileSync(settings, `SUDO_PASSWORD=private-test-value\nAPI_HOST=$(touch ${marker})\nASTROCTL_LANG="ko"\r\n`, { mode: 0o600 })
    writeFileSync(join(other, '.env'), 'ASTROCTL_LANG=ja\n', { mode: 0o600 })
    const env = { HOME: root, USERPROFILE: root, ASTRONEER_HOME: '', LANG: 'C' }
    expect(help(env)).toContain('사용법:')
    expect(help({ ...env, ASTRONEER_HOME: other })).toContain('使い方:')
    expect(help({ ...env, ASTRONEER_HOME: other }, '--home', '~/.astroneer')).toContain('사용법:')
    expect(help(env, 'start', '--home=' + other)).toContain('使い方:')
    expect(help(env, '--help', '--', '--home', other)).toContain('사용법:')
    expect(help({ ...env, ASTROCTL_LANG: 'en' }, '--home', other)).toContain('Usage:')
    const error = spawnSync(process.execPath, ['dist/index.js', '--home', home, '--invalid'], {
      encoding: 'utf8',
      env: { ...env, ASTROCTL_LANG: '  ' },
    })
    expect(error.status).toBe(1)
    expect(error.stderr).toContain('알 수 없는 옵션')
    expect(error.stderr + error.stdout).not.toContain('private-test-value')
    expect(existsSync(marker)).toBe(false)
    writeFileSync(settings, 'ASTROCTL_LANG=\n')
    expect(help({ ...env, LANG: 'ja' })).toContain('使い方:')
    writeFileSync(settings, 'ASTROCTL_LANG=en\n')
    expect(help({ ...env, LANG: 'ko' })).toContain('Usage:')
    rmSync(settings)
    symlinkSync(join(other, '.env'), settings)
    expect(help(env)).toContain('Usage:')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 20_000)

it('prints titles, commands and options in the selected language', () => {
  const en = help({ LANG: 'C.UTF-8' }, 'start')
  expect(en).toMatch(/^Usage: astroctl start /)
  expect(en).toContain('start a server')
  expect(en).toContain('(default: 600)')
  const ko = help({ LANG: 'ko_KR.UTF-8' }, 'start')
  expect(ko).toMatch(/^사용법: astroctl start /)
  expect(ko).toContain('(기본값: 600)')
  const ja = help({ ASTROCTL_LANG: 'ja' }, 'cluster', 'install')
  expect(ja).toMatch(/^使い方: astroctl cluster install /)
  expect(ja).toContain('(選択肢: "direct", "playit")')
})

it('leaves no Korean in the English or Japanese help of any command', () => {
  const commands = [
    '',
    'auth',
    'auth login',
    'create',
    'operation',
    'save',
    'world',
    'world create',
    'cluster',
    'cluster status',
    'cluster install',
    'cluster deploy',
    'cluster upgrade',
    'cluster reservations',
    'certificate issue',
    'playit',
    'playit setup',
    'backup',
    'restore',
    'lab',
  ]
  for (const command of commands)
    for (const ASTROCTL_LANG of ['en', 'ja'])
      expect(help({ ASTROCTL_LANG }, ...command.split(' ').filter(Boolean)), command).not.toMatch(
        /\p{Script=Hangul}/u,
      )
}, 60_000)
