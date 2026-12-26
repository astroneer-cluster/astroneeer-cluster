import { afterEach, beforeEach, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  renameSync,
  symlinkSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentFiles } from '../src/agent-files.js'

let home: string
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), 'astroctl-agents-'))))
afterEach(() => rmSync(home, { recursive: true, force: true }))
const read = (file: string) => readFileSync(join(home, file), 'utf8')
const all = [
  'AGENTS.md',
  'CLAUDE.md',
  '.agents/askpass',
  '.agents/skills/astroneer-monitor/SKILL.md',
  '.claude/skills/astroneer-monitor/SKILL.md',
  '.agents/skills/astroneer-manage/SKILL.md',
  '.claude/skills/astroneer-manage/SKILL.md',
  '.agents/skills/astroneer-setup/SKILL.md',
  '.claude/skills/astroneer-setup/SKILL.md',
  '.agents/skills/astroneer-cluster/SKILL.md',
  '.claude/skills/astroneer-cluster/SKILL.md',
]

it('gives Claude Code, Codex and Antigravity the same instructions and skills', () => {
  expect(agentFiles(home)).toEqual({ written: all, kept: [] })
  expect(read('CLAUDE.md')).toBe('@AGENTS.md\n')
  for (const skill of ['astroneer-monitor', 'astroneer-manage', 'astroneer-setup', 'astroneer-cluster']) {
    const text = read(`.agents/skills/${skill}/SKILL.md`)
    expect(read(`.claude/skills/${skill}/SKILL.md`)).toBe(text)
    const [, name, description] = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(text)!
    expect(name).toBe(skill)
    // Codex and Claude Code refuse a longer description.
    expect(description!.length).toBeLessThanOrEqual(1024)
    // A colon with a space ends the value in YAML.
    expect(description).not.toMatch(/: | #/)
  }
  if (process.platform !== 'win32') {
    expect(statSync(join(home, 'AGENTS.md')).mode & 0o777).toBe(0o600)
    expect(statSync(join(home, '.agents/askpass')).mode & 0o777).toBe(0o700)
  }
})
it('updates its own files and keeps the ones that somebody created or changed', () => {
  writeFileSync(join(home, 'CLAUDE.md'), 'my notes')
  expect(agentFiles(home).kept).toEqual(['CLAUDE.md'])
  appendFileSync(join(home, '.agents/skills/astroneer-manage/SKILL.md'), 'my rule')
  // An older version wrote AGENTS.md.
  writeFileSync(join(home, 'AGENTS.md'), 'older')
  const older = createHash('sha256').update('older').digest('hex') + '  AGENTS.md\n'
  const list = read('.agents/astroctl.sha256').replace(/.* AGENTS\.md\n/, () => older)
  writeFileSync(join(home, '.agents/astroctl.sha256'), list)
  const kept = ['CLAUDE.md', '.agents/skills/astroneer-manage/SKILL.md']
  expect(agentFiles(home)).toEqual({ written: all.filter((file) => !kept.includes(file)), kept })
  expect(read('AGENTS.md')).toContain('astroctl --help')
  expect(read('CLAUDE.md')).toBe('my notes')
  expect(read('.agents/skills/astroneer-manage/SKILL.md')).toContain('my rule')
  // The list names only the files that belong to astroctl, in the format of sha256sum.
  const lines = read('.agents/astroctl.sha256').trimEnd().split('\n')
  expect(lines.map((line) => line.split('  ')[1])).toEqual(all.filter((file) => !kept.includes(file)))
  for (const line of lines) {
    const [sum, file] = line.split('  ') as [string, string]
    expect(createHash('sha256').update(read(file)).digest('hex')).toBe(sum)
  }
  rmSync(join(home, 'CLAUDE.md'))
  expect(agentFiles(home).kept).toEqual(['.agents/skills/astroneer-manage/SKILL.md'])
})
it('works around a folder or file of the user with the same name', () => {
  mkdirSync(join(home, 'CLAUDE.md'))
  writeFileSync(join(home, '.claude'), 'mine')
  const kept = all.filter((file) => file === 'CLAUDE.md' || file.startsWith('.claude/'))
  expect(agentFiles(home)).toEqual({ written: all.filter((file) => !kept.includes(file)), kept })
  expect(read('.claude')).toBe('mine')
  expect(read('.agents/astroctl.sha256')).toContain('  AGENTS.md\n')
})
it('uses only commands and options that astroctl has', () => {
  agentFiles(home)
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
  const text = all.map((file) => (file.startsWith('.claude') ? '' : read(file))).join('\n')
  const calls = [...text.matchAll(/astroctl((?: (?:--[a-z-]+|[A-Za-z_]+|[0-9]+))+)/g)].map((m) =>
    m[1]!.trim(),
  )
  expect(calls.length).toBeGreaterThan(30)
  const names = [...run('').matchAll(/^  ([a-z]+)/gm)].map((m) => m[1]!)
  for (const call of calls) {
    const words = call.split(' ')
    const command = words.find((word) => !word.startsWith('--'))
    if (!command) continue
    // A sentence such as "with astroctl and kubectl" names no command.
    if (!names.includes(command)) {
      expect(['and', 'monitors', 'has', 'It'], call).toContain(command)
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
}, 60_000)
it('gives sudo the password only from a private file', () => {
  if (process.platform === 'win32') return
  agentFiles(home)
  const askpass = join(home, '.agents/askpass')
  expect(() => execFileSync(askpass, { stdio: 'pipe' })).toThrow('Only sudo -A may run this program')
  // The name of the parent process decides. A script has the name of its file.
  writeFileSync(join(home, 'sudo'), `#!/bin/sh\n'${askpass}' prompt\nexit $?\n`, { mode: 0o700 })
  const ask = () => execFileSync(join(home, 'sudo'), { encoding: 'utf8', stdio: 'pipe' })
  expect(ask).toThrow('has not saved SUDO_PASSWORD')
  writeFileSync(join(home, '.env'), "OTHER=1\nSUDO_PASSWORD=a 'b' $c=\\d\r\n", { mode: 0o600 })
  expect(ask()).toBe("a 'b' $c=\\d\n")
  execFileSync('chmod', ['644', join(home, '.env')])
  expect(ask).toThrow('chmod 600')
  execFileSync('chmod', ['600', join(home, '.env')])
  renameSync(join(home, '.env'), join(home, 'linked'))
  symlinkSync(join(home, 'linked'), join(home, '.env'))
  expect(ask()).toBe("a 'b' $c=\\d\n")
  for (const line of ['', 'export SUDO_PASSWORD=x', 'SUDO_PASSWORD = x', 'SUDO_PASSWORD=']) {
    writeFileSync(join(home, '.env'), line + '\n')
    expect(ask, line).toThrow('no line that starts with SUDO_PASSWORD=')
  }
})
it('writes the files with init and names the ones it kept', () => {
  const init = (...args: string[]) =>
    execFileSync(process.execPath, ['dist/index.js', 'init', '--home', home, ...args], { encoding: 'utf8' })
  expect(JSON.parse(init('--json')).agents).toEqual({ written: all, kept: [] })
  expect(existsSync(join(home, 'AGENTS.md'))).toBe(true)
  expect(init()).toContain('Claude Code, Codex')
  writeFileSync(join(home, 'AGENTS.md'), 'mine')
  expect(init()).toContain('Your own version stays  AGENTS.md')
})
