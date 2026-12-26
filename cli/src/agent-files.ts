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
  for (const skill of ['astroneer-monitor', 'astroneer-manage', 'astroneer-setup', 'astroneer-cluster'])
    for (const dir of ['.agents', '.claude']) files[`${dir}/skills/${skill}/SKILL.md`] = source(skill + '.md')
  return files
}

function write(path: string, text: string, ours?: string) {
  try {
    const have = existsSync(path) ? sum(readFileSync(path)) : undefined
    if (have === sum(text)) return true
    if (have && have !== ours) return false
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(path, text, { mode: path.endsWith('askpass') ? 0o700 : 0o600 })
    return true
  } catch (error) {
    // A folder with the name of the file, or a file with the name of its folder.
    if (['EISDIR', 'ENOTDIR', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
}

/** Write the instructions and skills for coding assistants. A file that the user created or changed stays. */
export function agentFiles(home: string) {
  const path = join(home, list)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  // The format of sha256sum. The uninstaller reads it to delete only unchanged files.
  const sums = new Map<string, string>()
  for (const line of existsSync(path) ? readFileSync(path, 'utf8').split('\n') : []) {
    const [, hash, file] = /^([0-9a-f]{64})  (.+)$/.exec(line) ?? []
    if (hash && file) sums.set(file, hash)
  }
  const written: string[] = []
  const kept: string[] = []
  try {
    for (const [file, text] of Object.entries(contents())) {
      if (write(join(home, file), text, sums.get(file))) {
        sums.set(file, sum(text))
        written.push(file)
      } else {
        sums.delete(file)
        kept.push(file)
      }
    }
  } finally {
    // Also after an error, so that the written files are known as ours.
    writeFileSync(path, [...sums].map(([file, hash]) => `${hash}  ${file}\n`).join(''), { mode: 0o600 })
  }
  return { written, kept }
}
