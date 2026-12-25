// Check that a setup script says the same in every language and passes the values its messages need.
import { readFileSync } from 'node:fs'
const text = readFileSync(process.argv[2], 'utf8')
const problems = [], translated = /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u
const blocks = {}
let code = text
for (const lang of ['en', 'ko', 'ja']) {
  blocks[lang] = {}
  for (const name of ['usage', 'messages']) {
    const block = text.match(new RegExp(`^${name}_${lang}\\(\\) \\{\\n[^]*?^\\}\\n`, 'm'))[0]
    blocks[lang][name] = block
    code = code.replace(block, '')
  }
  blocks[lang].map = new Map([...blocks[lang].messages.matchAll(/^ {4}\[(\w+)\]='(.*)'$/gm)].map((m) => [m[1], m[2]]))
  if (blocks[lang].map.size !== blocks[lang].messages.match(/^ {4}\[/gm).length) problems.push(`${lang}: unreadable or repeated message`)
}
code.split('\n').forEach((line) => translated.test(line) && problems.push('text outside the messages: ' + line.trim()))
code = code.replace(/(^|\s)#.*$/gm, '')
if (translated.test(blocks.en.usage + blocks.en.messages)) problems.push('en: text in another language')
if (/\p{Script=Hangul}/u.test(blocks.ja.usage + blocks.ja.messages)) problems.push('ja: Korean text')
if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(blocks.ko.usage + blocks.ko.messages)) problems.push('ko: Japanese text')
// Placeholders, setting keys, options, commands, paths, addresses, limits and product names.
const facts = (s) => (s.match(/\{\d\}(?:-0)?|(?<!\w)-[a-z] [\w-]+|(?<!\w)--?[a-z][\w-]+|[A-Z][A-Z0-9]*_[A-Z0-9_]+|_[A-Z_]+|[\w.\/-]*[\/.][\w.\/-]*\w|\d+-\d+|64|yes|KEY=|astroctl \w+|kubectl|logs|Steam|Playit|Local (?:port|IP)|WSL|Windows|K3s|UDP|PowerShell|second(?= (?:server|서버|サーバー))|factory/g) ?? []).sort()
for (const lang of ['ko', 'ja']) {
  for (const key of new Set([...blocks.en.map.keys(), ...blocks[lang].map.keys()])) {
    const [a, b] = [blocks.en.map.get(key), blocks[lang].map.get(key)]
    if (!a || !b) problems.push(`${lang}: ${key} is missing in one language`)
    else if (String(facts(a)) !== String(facts(b))) problems.push(`${lang}: ${key}: ${facts(a)} != ${facts(b)}`)
  }
  const keys = (s) => String(s.match(/^ {2}(?:--[a-z-]+(?: FILE)?|[A-Z][A-Z0-9_]+(?:, [A-Z0-9_]+)*)(?= {2}|$)/gm))
  if (keys(blocks.en.usage) !== keys(blocks[lang].usage)) problems.push(`${lang}: the help lists other settings`)
}
const used = new Set(code.match(/(?<=MESSAGES\[)\w+/g))
for (const [, key, args] of code.matchAll(/\b(?:msg|say|note|die|confirm) ([a-z][a-z0-9_]*)((?: (?:"(?:[^"]|"\$\{[^}]*\}")*"|'[^']*'))*)/g)) {
  used.add(key)
  const message = blocks.en.map.get(key)
  if (!message) { problems.push('undefined: ' + key); continue }
  const wanted = Math.max(0, ...[...message.matchAll(/\{(\d)\}/g)].map((m) => Number(m[1])))
  const given = (args.match(/ (?:"(?:[^"]|"\$\{[^}]*\}")*"|'[^']*')/g) ?? []).length
  if (wanted !== given) problems.push(`${key} needs ${wanted} values and gets ${given}`)
}
for (const key of blocks.en.map.keys()) if (!used.has(key)) problems.push('unused: ' + key)
if (problems.length) { console.error(problems.join('\n')); process.exit(1) }
