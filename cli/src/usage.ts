import { catalogs, messages } from './messages/index.js'

const { usage } = messages
const near = String.raw`(?:\n\(Did you mean (?:one of )?(.*)\?\))?`
const similar = (text: string, names?: string) => (names ? text + '\n' + usage.similar(names) : text)
// commander has no translation hook, so match the sentences of the pinned version.
const rules: [string, (...values: string[]) => string][] = [
  [`missing required argument '(.*)'`, usage.missingArgument],
  [`option '(.*)' argument missing`, usage.missingValue],
  [`required option '(.*)' not specified`, usage.missingOption],
  [`unknown option '(.*?)'${near}`, (option, names) => similar(usage.unknownOption(option), names)],
  [`unknown command '(.*?)'${near}`, (command, names) => similar(usage.unknownCommand(command), names)],
  [String.raw`too many arguments for '(.*?)'\. Expected (\d+) arguments? but got (\d+)\.`, usage.tooMany],
  [
    String.raw`option '(.*?)' argument '(.*)' is invalid\. (.*)`,
    (option, value, reason) =>
      usage.invalid(
        option,
        value,
        reason.replace(/^Allowed choices are (.*)\.$/, (_, c) => usage.choices(c)),
      ),
  ],
]

/** Translates an error sentence from commander and keeps a sentence that it does not know. */
export function usageError(text: string) {
  if (messages === catalogs.en) return text
  for (const [pattern, say] of rules) {
    const found = text.match(new RegExp(`^error: ${pattern}\n$`, 's'))
    if (found) return say(...found.slice(1)) + '\n'
  }
  return text
}
