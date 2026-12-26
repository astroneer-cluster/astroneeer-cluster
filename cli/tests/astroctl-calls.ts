import { expect } from 'vitest'
import { execFileSync } from 'node:child_process'

const help = new Map<string, string>()
const run = (words: string) => {
  if (!help.has(words))
    help.set(
      words,
      execFileSync(process.execPath, ['dist/index.js', ...words.split(' ').filter(Boolean), '--help'], {
        encoding: 'utf8',
      }),
    )
  return help.get(words)!
}

/** Compares each "astroctl …" in the text with the help of the built command. Returns how many there were. */
export function expectKnownCalls(text: string, prose: string[] = []): number {
  const calls = [
    ...text.matchAll(/astroctl((?: (?:--[a-z-]+|[A-Za-z_]+|[0-9]+|\$ctx|~\/\S+|<[^>\n]+>))+)/g),
  ].map((m) => m[1]!.trim().replace(/<[^>]+>/g, 'VALUE'))
  const names = [...run('').matchAll(/^  ([a-z]+)/gm)].map((m) => m[1]!)
  for (const call of calls) {
    const words = call.split(' ')
    const command = words.find((word) => !word.startsWith('--'))
    if (!command || command === 'VALUE') continue
    if (!names.includes(command)) {
      expect(prose, call).toContain(command)
      continue
    }
    const second = words[words.indexOf(command) + 1]
    const group =
      run(command).includes('\nCommands:') && second && /^[a-z]+$/.test(second) ? ' ' + second : ''
    const page = run(command + group)
    expect(page, call).toMatch(new RegExp(`^Usage: astroctl ${command}${group}( |$)`, 'm'))
    for (const option of words.filter((word) => word.startsWith('--')))
      expect(page + run(''), call).toMatch(new RegExp(`${option}\\b`))
  }
  return calls.length
}
