import { join } from 'node:path'
import { installationHome, readPrivateFile } from './home.js'

const languages = ['en', 'ko', 'ja'] as const
export type Language = (typeof languages)[number]
// People often enter the country code. ISO 639 does not use jp, and kr matters only in LANG.
const countries: Record<string, string> = { jp: 'ja', kr: 'ko' }

// Help and error messages are built before Commander parses the command.
function configuredLanguage() {
  let option: string | undefined
  const args = process.argv.slice(2)
  const passthrough = args[0] === 'lab' && args[1] && !args[1].startsWith('-')
  for (let i = 0; !passthrough && i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') break
    if (arg === '--home') option = args[++i]
    else if (arg.startsWith('--home=')) option = arg.slice('--home='.length)
  }
  const home = installationHome(option)
  if (!home) return
  const file = readPrivateFile(join(home, '.env'), 1024 * 1024)
  if (!file) return
  let selected: string | undefined
  for (const line of file.split('\n')) {
    const match = line.trim().match(/^ASTROCTL_LANG\s*=\s*(.*)$/)
    const value = match?.[1].replace(/^(['"])(.*)\1$/, '$2').trim()
    if (value) selected = value
  }
  return selected
}

/** The first setting with a value decides. C, POSIX and unsupported languages use English. */
export function language(
  env: Record<string, string | undefined> = process.env,
  system = () => Intl.DateTimeFormat().resolvedOptions().locale,
): Language {
  const code = (value: string) =>
    value
      .trim()
      .toLowerCase()
      .split(/[-_.@]/)[0]
  const setting = env.ASTROCTL_LANG?.trim() || (env === process.env && configuredLanguage())
  const chosen = setting && code(setting)
  const found = chosen
    ? Object.hasOwn(countries, chosen)
      ? countries[chosen]
      : chosen
    : code(env.LC_ALL || env.LC_MESSAGES || env.LANG || system())
  return languages.find((name) => name === found) ?? 'en'
}
