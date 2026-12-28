import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = (...args: string[]) =>
  execFileSync(process.execPath, ['dist/index.js', ...args], { encoding: 'utf8', stdio: 'pipe' })
it('explains K3s offline from any home and supports structured output', () => {
  const doc = JSON.parse(cli('cluster', 'explain', '--json'))
  expect(doc.namespaces.map((n: any) => n.name)).toContain('astro-servers')
  expect(doc.paths.join(' ')).toContain('8444')
  expect(cli('--version').trim()).toBe(JSON.parse(readFileSync('package.json', 'utf8')).version)
  expect(cli('capabilities').trim().split('\n')).toContain('static-ip-acl/v1')
})
it('initializes a separate installation without modifying a profile', () => {
  const home = mkdtempSync(join(tmpdir(), 'astroctl-'))
  try {
    const path = join(home, 'auth.json')
    writeFileSync(path, 'preserved')
    cli('init', '--home', home)
    expect(existsSync(join(home, 'README.txt'))).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('preserved')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
it('rejects missing context before using kubectl and gives actionable diagnostics', () => {
  try {
    cli('cluster', 'status')
    throw Error('should fail')
  } catch (e: any) {
    expect(e.status).not.toBe(0)
    expect(e.stderr).toContain('--context')
  }
})

it('fails when the diagnosis could not measure the game and still prints the report', () => {
  const empty = mkdtempSync(join(tmpdir(), 'no-kubectl-'))
  try {
    execFileSync(
      process.execPath,
      ['dist/index.js', '--json', 'doctor', '--context', 'absent', '--performance', 'factory'],
      { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, PATH: empty, Path: empty } },
    )
    throw Error('should fail')
  } catch (e: any) {
    expect(e.status).toBe(1)
    expect(JSON.parse(e.stdout).discovery).toBe('unavailable')
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})
it('refuses a name that the game console cannot read', () => {
  try {
    cli('category', 'factory', '나', 'admin')
    throw Error('should fail')
  } catch (e: any) {
    expect(e.stderr).toContain('astroctl admin')
  }
})
it('runs lab subcommand help without requiring production credentials', () => {
  expect(cli('lab', 'verify-management', '--help')).toContain('--operator')
  expect(() => cli('lab', '../index')).toThrow()
})
it('stages packaged templates in a clean home without external programs', () => {
  const home = mkdtempSync(join(tmpdir(), 'offline-'))
  try {
    const result = execFileSync(
      process.execPath,
      ['dist/index.js', 'cluster', 'install', '--home', home, '--json'],
      { encoding: 'utf8', env: { ...process.env, PATH: '' } },
    )
    expect(JSON.parse(result).created).toBe(true)
    expect(existsSync(join(home, 'cluster/deploy/k3s/overlays/single-node/kustomization.yaml'))).toBe(true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
