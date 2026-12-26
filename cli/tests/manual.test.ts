import { expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expectKnownCalls } from './astroctl-calls.js'

const pages = readdirSync('manual/en').filter((file) => file.endsWith('.md'))
const read = (lang: string, page: string) => readFileSync(join('manual', lang, page), 'utf8')
const languages = ['en', 'ko', 'ja']
const blocks = (text: string) => [...text.matchAll(/^```\w*\n(.*?)^```$/gms)].map((m) => m[1]!)
/** Code blocks and `code` in the text. Sentences may use the name astroctl freely. */
const code = (text: string) =>
  [
    ...blocks(text),
    ...[...text.replace(/^```.*?^```$/gms, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!),
  ].join('\n')

it.each(languages)(
  'names only commands and options that astroctl has (%s)',
  (lang) => {
    const text = pages.map((page) => code(read(lang, page))).join('\n')
    expect(expectKnownCalls(text)).toBeGreaterThan(60)
  },
  60_000,
)

it.each(languages)('names only settings that the installer and the uninstaller know (%s)', (lang) => {
  const script = (name: string) => readFileSync(`scripts/k3s/${name}.sh`, 'utf8')
  const setup = script('ubuntu-setup')
  const known = new Set([
    ...setup.match(/^KEYS=\((.*)\)$/m)![1]!.split(' '),
    ...setup
      .match(/^SERVER_KEYS='(.*)'$/m)![1]!
      .split('|')
      .map((key) => `SERVER_n_${key}`),
  ])
  if (setup.includes('SUDO_PASSWORD')) known.add('SUDO_PASSWORD')
  // A variable of sudo itself.
  known.add('SUDO_ASKPASS')
  if (script('ubuntu-uninstall').includes('REMOVE_NODE')) known.add('REMOVE_NODE')
  const settings = pages.flatMap((page) =>
    [
      ...code(read(lang, page)).matchAll(
        /(?<![\w$./-])((?:SERVER|PLAYIT|STORAGE|NODE2|API|SUDO|REMOVE)_[A-Z0-9_]*[A-Z0-9])(?![\w.])/g,
      ),
    ].map((m) => m[1]!.replace(/^SERVER_\d+_/, 'SERVER_n_')),
  )
  expect(settings.length).toBeGreaterThan(40)
  expect([...new Set(settings)].filter((name) => !known.has(name) && !/^PLAYIT_KEY_\d$/.test(name))).toEqual(
    [],
  )
})

it.each(['ko', 'ja'])(
  'has the same pages, sections, tables and commands as the English manual (%s)',
  (lang) => {
    expect(readdirSync(join('manual', lang)).sort()).toEqual(readdirSync('manual/en').sort())
    for (const page of pages) {
      const shape = (text: string) => {
        const prose = text.replace(/^```.*?^```$/gms, '')
        return {
          headings: [...prose.matchAll(/^(#+) /gm)].map((m) => m[1]),
          rows: [...prose.matchAll(/^\|.*\|$/gm)].length,
          blocks: blocks(text).length,
        }
      }
      expect(shape(read(lang, page)), page).toEqual(shape(read('en', page)))
    }
  },
)
