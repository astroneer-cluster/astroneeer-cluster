import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const folder = import.meta.url.endsWith('.ts') ? '../agent/' : '../cli/agent/'
const source = (name: string) => readFileSync(new URL(folder + name, import.meta.url), 'utf8')
const sum = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const list = '.agents/astroctl.sha256'

function contents() {
  const files: Record<string, string> = {
    'AGENTS.md': source('instructions.md'),
    'CLAUDE.md': '@AGENTS.md\n',
    '.agents/askpass': source('askpass.sh'),
  }
  // Codex and Antigravity read .agents, Claude Code reads .claude.
  for (const skill of ['astroneer-monitor', 'astroneer-manage'])
    for (const dir of ['.agents', '.claude']) files[`${dir}/skills/${skill}/SKILL.md`] = source(skill + '.md')
  return files
}

/** Write the instructions and skills for coding agents. A file that the user created or changed stays. */
export function agentFiles(home: string) {
  const path = join(home, list)
  // The format of sha256sum. The uninstaller reads it to delete only unchanged files.
  const ours = new Set(existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [])
  const written: string[] = []
  const kept: string[] = []
  const lines: string[] = []
  for (const [file, text] of Object.entries(contents())) {
    const target = join(home, file)
    const line = `${sum(text)}  ${file}`
    const have = existsSync(target) ? `${sum(readFileSync(target))}  ${file}` : undefined
    if (have && have !== line && !ours.has(have)) {
      kept.push(file)
      continue
    }
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    if (have !== line) writeFileSync(target, text, { mode: file === '.agents/askpass' ? 0o700 : 0o600 })
    written.push(file)
    lines.push(line)
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, lines.map((line) => line + '\n').join(''), { mode: 0o600 })
  return { written, kept }
}
