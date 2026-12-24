import { expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requireCondition } from '../src/inventory-pool.js'
import { catalogs } from '../src/messages/index.js'

const hangul = /\p{Script=Hangul}/u
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u

function run(lang: string, ...args: string[]) {
  const home = mkdtempSync(join(tmpdir(), 'astroctl-messages-'))
  try {
    return spawnSync(process.execPath, ['dist/index.js', ...args], {
      encoding: 'utf8',
      env: { ...process.env, ASTROCTL_LANG: lang, ASTRONEER_HOME: home, PATH: '' },
    })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

/** Lists every message with its path. Functions get marked values that must appear in the sentence. */
function sentences(value: unknown, path = ''): [string, string][] {
  if (typeof value === 'string') return [[path, value]]
  if (typeof value === 'function') {
    const marks = Array.from({ length: value.length }, (_, i) => `<value-${i}>`)
    const text: string = value(...marks)
    for (const mark of marks) expect(text, path).toContain(mark)
    return [[path, text]]
  }
  return Object.entries(value as object).flatMap(([key, item]) => sentences(item, `${path}.${key}`))
}

it('has the same messages with the same values in every language', () => {
  const [en, ko, ja] = [catalogs.en, catalogs.ko, catalogs.ja].map((catalog) => sentences(catalog))
  const arity = (list: [string, string][]) =>
    list.map(([path, text]) => [path, [...new Set(text.match(/<value-\d>/g))].sort()])
  expect(arity(ko)).toEqual(arity(en))
  expect(arity(ja)).toEqual(arity(en))
  for (const [path, text] of [...en, ...ko, ...ja]) expect(text.trim(), path).not.toBe('')
  for (const [path, text] of en) expect(text, path).toMatch(/^[\x20-\x7e→·]+$/)
  for (const [path, text] of ko) expect(text, path).not.toMatch(kana)
  for (const [path, text] of ja) expect(text, path).not.toMatch(hangul)
})

it('keeps commands, options and ports in every translation', () => {
  const facts = (list: [string, string][]) =>
    list.map(([path, text]) => [
      path,
      (
        text.match(
          /--[a-z-]+|astroctl (?:auth login|cluster \w+|operation|restart|doctor|status)|\b\d{3,5}\b/g,
        ) ?? []
      ).sort(),
    ])
  const en = facts(sentences(catalogs.en))
  expect(facts(sentences(catalogs.ko))).toEqual(en)
  expect(facts(sentences(catalogs.ja))).toEqual(en)
})

it('keeps Korean and Japanese text in the translation files', () => {
  const sources = readdirSync('cli/src', { recursive: true, encoding: 'utf8' })
    .map((name) => name.replaceAll('\\', '/'))
    .filter((name) => name.endsWith('.ts') && !/^(help|messages\/(ko|ja))\.ts$/.test(name))
  expect(sources).toContain('inventory/index.ts')
  for (const name of sources) {
    const text = readFileSync(join('cli/src', name), 'utf8')
    expect(hangul.test(text) || kana.test(text), name).toBe(false)
  }
})

it.each([
  ['en', /Enter on or off/, /required option/, /kubectl was not found on PATH/],
  ['ko', /on 또는 off를 입력/, /필수 옵션/, /PATH에서 찾을 수 없습니다/],
  ['ja', /on または off を入力/, /必須のオプション/, /PATH に kubectl が見つかりません/],
])('prints errors in %s', (lang, setting, required, missing) => {
  const invalid = run(lang, 'whitelist', 'factory', 'maybe')
  expect(invalid.status).toBe(1)
  expect(invalid.stderr).toMatch(setting)
  expect(JSON.parse(run(lang, '--json', 'whitelist', 'factory', 'maybe').stderr).error).toMatch(setting)
  const context = run(lang, 'doctor')
  expect(context.status).toBe(1)
  expect(context.stderr).toMatch(required)
  const lookup = run(lang, 'cluster', 'namespaces', '--context', 'none')
  expect(lookup.status).toBe(1)
  expect(lookup.stdout).toMatch(missing)
})

it('translates command line errors and keeps the original English', () => {
  const cases: [string[], string, RegExp, RegExp][] = [
    [['status'], "error: missing required argument 'server'", /필수 인수 'server'/, /必須の引数 'server'/],
    [
      ['doctor', '--context'],
      "error: option '--context <name>' argument missing",
      /옵션 '--context <name>'의 값/,
      /オプション '--context <name>' の値/,
    ],
    [
      ['doctor'],
      "error: required option '--context <name>' not specified",
      /필수 옵션 '--context <name>'/,
      /必須のオプション '--context <name>'/,
    ],
    [
      ['statu'],
      "error: unknown command 'statu'\n(Did you mean status?)",
      /알 수 없는 명령 'statu'\n\(.*status\)/,
      /不明なコマンド 'statu'\n\(.*status\)/,
    ],
    [
      ['list', '--jso'],
      "error: unknown option '--jso'\n(Did you mean --json?)",
      /알 수 없는 옵션 '--jso'\n\(.*--json\)/,
      /不明なオプション '--jso'\n\(.*--json\)/,
    ],
    [
      ['savea'],
      "error: unknown command 'savea'\n(Did you mean one of save, saves?)",
      /'savea'\n\(.*save, saves\)/,
      /'savea'\n\(.*save, saves\)/,
    ],
    [
      ['list', 'extra'],
      "error: too many arguments for 'list'. Expected 0 arguments but got 1.",
      /'list' 명령의 인수가 너무 많습니다. 필요한 개수 0, 입력한 개수 1/,
      /'list' の引数が多すぎます。必要な数 0、入力された数 1/,
    ],
    [
      ['start', 'factory', '--timeout', '0'],
      "error: option '--timeout <seconds>' argument '0' is invalid. Enter 1 to 86400 seconds.",
      /값 '0'이\(가\) 올바르지 않습니다\. 1~86400초/,
      /値 '0' が正しくありません。1~86400 秒/,
    ],
    [
      ['world', 'create', 'factory', 'New', '--mode', 'hard'],
      "error: option '--mode <mode>' argument 'hard' is invalid. Allowed choices are standard, megatech, glitchwalkers.",
      /사용할 수 있는 값: standard, megatech, glitchwalkers/,
      /使用できる値: standard, megatech, glitchwalkers/,
    ],
  ]
  for (const [args, en, ko, ja] of cases) {
    expect(run('en', ...args).stderr).toContain(en + '\n')
    for (const [lang, pattern] of [
      ['ko', ko],
      ['ja', ja],
    ] as const) {
      const { status, stderr } = run(lang, ...args)
      expect(status).toBe(1)
      expect(stderr).toMatch(pattern)
      expect(stderr).not.toMatch(/^error:|Did you mean|Allowed choices/m)
    }
  }
}, 60_000)

it('translates the binding error shared with the cluster validator', () => {
  const shared = 'Invalid or conflicting resource binding'
  expect(() => requireCondition(false)).toThrow(shared)
  expect(readFileSync('cli/src/index.ts', 'utf8')).toContain(`'${shared}'`)
})

it('changes only descriptive text in JSON', () => {
  const [en, ko, ja] = ['en', 'ko', 'ja'].map((lang) => {
    const { stdout } = run(lang, 'cluster', 'explain', '--json')
    return JSON.parse(stdout)
  })
  const names = (guide: typeof en) => guide.namespaces.map((item: { name: string }) => item.name)
  expect(Object.keys(ko)).toEqual(Object.keys(en))
  expect(Object.keys(ja)).toEqual(Object.keys(en))
  expect([ko.source, names(ko)]).toEqual([en.source, names(en)])
  expect([ja.source, names(ja)]).toEqual([en.source, names(en)])
  expect(JSON.stringify(ko)).toMatch(hangul)
  expect(JSON.stringify(ja)).toMatch(kana)
  expect(JSON.stringify(en)).not.toMatch(/\p{Script=Hangul}|\p{Script=Katakana}/u)
})
