import { expect } from 'vitest'
import { execFileSync } from 'node:child_process'

const pages = new Map<string, string>()
const help = (words = '') => {
  if (!pages.has(words))
    pages.set(
      words,
      execFileSync(process.execPath, ['dist/index.js', ...words.split(' ').filter(Boolean), '--help'], {
        encoding: 'utf8',
      }),
    )
  return pages.get(words)!
}
const commands = (page: string) =>
  [...page.replace(/^.*?\nCommands:\n/s, '').matchAll(/^  ([a-z]+)/gm)].map((m) => m[1]!)
const hasOption = (page: string, option: string) => new RegExp(`${option}(?![\\w-])`).test(page)

/** The code blocks of a Markdown text with their language. */
export const blocks = (text: string) =>
  [...text.matchAll(/^ *```(\w*)\n(.*?)^ *```$/gms)].map((m) => ({ lang: m[1]!, code: m[2]! }))
/** Each `code` in the sentences of a Markdown text. */
export const spans = (text: string) =>
  [...text.replace(/^ *```.*?^ *```$/gms, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!)

/** Compares each "astroctl …" in the code of a Markdown text with the help of the built command. */
export function expectKnownCalls(text: string): number {
  const code = [...blocks(text).map((block) => block.code), ...spans(text)].join('\n')
  const calls = [
    ...code.replace(/<[^>\n]+>/g, 'VALUE').matchAll(/(?<![\w/@.-])astroctl((?: (?![#&|;\\])[^\s]+)+)/g),
  ].map((m) => m[1]!.trim())
  for (const call of calls) {
    const words = call.split(' ')
    const command = words.find((word) => !word.startsWith('--'))
    if (!command || command === 'VALUE') continue
    expect(commands(help()), call).toContain(command)
    const second = words[words.indexOf(command) + 1] ?? ''
    const group = help(command).includes('\nCommands:') && /^[a-z]+$/.test(second) ? ` ${second}` : ''
    const page = help(command + group)
    expect(page, call).toMatch(new RegExp(`^Usage: astroctl ${command}${group}( |$)`, 'm'))
    for (const [option] of words.flatMap((word) => [...word.matchAll(/^--[a-z][a-z-]*/g)]))
      expect(hasOption(page + help(), option), `${option} in astroctl ${call}`).toBe(true)
  }
  return calls.length
}

/** Whether a command of astroctl has the option. */
export const isOption = (option: string) =>
  commands(help()).some((command) => {
    const page = help(command)
    const groups = page.includes('\nCommands:') ? commands(page).filter((name) => name !== 'help') : []
    return [page, ...groups.map((group) => help(`${command} ${group}`))].some((text) =>
      hasOption(text, option),
    )
  })
