import { expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { blocks, expectKnownCalls, isOption, spans } from './astroctl-calls.js'

const pages = readdirSync('manual/en').filter((file) => file.endsWith('.md'))
const read = (lang: string, page: string) => readFileSync(join('manual', lang, page), 'utf8')
const all = (lang: string) => pages.map((page) => read(lang, page)).join('\n')
const script = (name: string) => readFileSync(`scripts/k3s/${name}.sh`, 'utf8')
const setup = script('ubuntu-setup')
const uninstall = script('ubuntu-uninstall')
const languages = ['en', 'ko', 'ja']

it.each(languages)(
  'names only commands and options that exist (%s)',
  (lang) => {
    expect(expectKnownCalls(all(lang))).toBeGreaterThan(60)
    const options = new Set(spans(all(lang)).flatMap((span) => /^--[a-z][a-z-]*/.exec(span) ?? []))
    expect(options.size).toBeGreaterThan(10)
    const known = (option: string) =>
      [setup, uninstall].some((text) => new RegExp(`${option}(?![\\w-])`).test(text)) || isOption(option)
    expect([...options].filter((option) => !known(option))).toEqual([])
  },
  60_000,
)

it.each(languages)('names only settings that the installer and the uninstaller know (%s)', (lang) => {
  const known = new Set([
    ...setup.match(/^KEYS=\((.*)\)$/m)![1]!.split(' '),
    ...setup
      .match(/^SERVER_KEYS='(.*)'$/m)![1]!
      .split('|')
      .map((key) => `SERVER_n_${key}`),
    // A variable of sudo itself.
    'SUDO_ASKPASS',
  ])
  if (setup.includes('SUDO_PASSWORD')) known.add('SUDO_PASSWORD')
  if (uninstall.includes('REMOVE_NODE')) known.add('REMOVE_NODE')
  const code = [...blocks(all(lang)).map((block) => block.code), ...spans(all(lang))].join('\n')
  const settings = [
    ...code.matchAll(
      /(?<![\w$./-])((?:SERVER|PLAYIT|STORAGE|NODE2|API|SUDO|REMOVE)_[A-Z0-9_]*[A-Z0-9])(?![\w.])/g,
    ),
  ].map((m) => m[1]!.replace(/^SERVER_\d+_/, 'SERVER_n_'))
  expect(settings.length).toBeGreaterThan(40)
  expect([...new Set(settings)].filter((name) => !known.has(name))).toEqual([])
})

it.each(['ko', 'ja'])(
  'has the same pages, sections, tables and commands as the English manual (%s)',
  (lang) => {
    expect(readdirSync(join('manual', lang)).sort()).toEqual(readdirSync('manual/en').sort())
    for (const page of pages) {
      const shape = (text: string) => {
        const prose = text.replace(/^ *```.*?^ *```$/gms, '')
        return {
          headings: [...prose.matchAll(/^(#+) /gm)].map((m) => m[1]),
          rows: [...prose.matchAll(/^\|.*\|$/gm)].length,
          // The languages differ in comments, placeholders, prompts and the language of the output.
          blocks: blocks(text).map((block) =>
            block.lang === 'text'
              ? 'text'
              : block.code
                  .replace(/(^|\s+)#.*$/gm, '')
                  .replace(/<[^>\n]+>/g, '<>')
                  .replace(/(export )?ASTROCTL_LANG=\w+\s?/g, '')
                  .replace(/read -rsp "[^"]*"/g, 'read -rsp ""'),
          ),
        }
      }
      expect(shape(read(lang, page)), page).toEqual(shape(read('en', page)))
    }
  },
)
