const languages = ['en', 'ko', 'ja'] as const
export type Language = (typeof languages)[number]
// People often enter the country code. ISO 639 does not use jp, and kr matters only in LANG.
const countries: Record<string, string> = { jp: 'ja', kr: 'ko' }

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
  const chosen = env.ASTROCTL_LANG && code(env.ASTROCTL_LANG)
  const found = chosen
    ? Object.hasOwn(countries, chosen)
      ? countries[chosen]
      : chosen
    : code(env.LC_ALL || env.LC_MESSAGES || env.LANG || system())
  return languages.find((name) => name === found) ?? 'en'
}
