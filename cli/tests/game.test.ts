import { expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, existsSync, rmSync, readFileSync, writeFileSync, symlinkSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { parseAllDocuments } from 'yaml'
import { createHash } from 'node:crypto'
import { configure } from '../../deploy/k3s/base/game-config/configure-game.ts'

let dir: string, engine: string, settings: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'game-'))
  engine = join(dir, 'Engine.ini')
  settings = join(dir, 'AstroServerSettings.ini')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
it('initializes a private RCON password only once', () => {
  configure(dir, '192.0.2.55', 35769, true)
  const saved = readFileSync(settings, 'utf8')
  expect(readFileSync(engine, 'utf8')).toBe('[URL]\nPort=35769\n')
  expect(saved).toMatch(/PublicIP=192.0.2.55\nConsolePort=1234\nConsolePassword=[0-9a-f]{48}\n/)
  if (process.platform !== 'win32') expect(statSync(settings).mode & 0o777).toBe(0o660)
  configure(dir, '192.0.2.55', 35769, true)
  expect(readFileSync(settings, 'utf8')).toBe(saved)
})
it('patches only the target section, preserving ownership, active world and password', () => {
  const before =
    '[Other]\nPublicIP=10.0.0.1\n[/Script/Astro.AstroServerSettings]\nActiveSaveFileDescriptiveName=SAVE_3\nConsolePassword=unchanged\n'
  writeFileSync(settings, before + 'PublicIP=10.0.0.1\n', { mode: 0o640 })
  writeFileSync(engine, '[Unrelated]\nPort=1234\n[url]\n; note\n Port = 8777\n')
  configure(dir, '192.0.2.55', 35769, true)
  expect(readFileSync(settings, 'utf8')).toBe(before + 'PublicIP=192.0.2.55\nConsolePort=1234\n')
  expect(readFileSync(engine, 'utf8')).toBe('[Unrelated]\nPort=1234\n[url]\n; note\n Port=35769\n')
  if (process.platform !== 'win32') expect(statSync(settings).mode & 0o777).toBe(0o640)
  const ino = statSync(engine).ino
  configure(dir, '192.0.2.55', 35769)
  expect(statSync(engine).ino).toBe(ino)
})
it.each([false, true])('preserves UTF-16, CRLF and repeated values (BE %s)', (be) => {
  const encode = (text: string) => {
    const b = Buffer.from('\ufeff' + text, 'utf16le')
    return be ? b.swap16() : b
  }
  writeFileSync(engine, encode('[URL]\r\nPort=7777\r\nPort=8777\r\n'))
  configure(dir, '192.0.2.55', 35769)
  expect(readFileSync(engine)).toEqual(encode('[URL]\r\nPort=35769\r\nPort=35769\r\n'))
})
it.skipIf(process.platform === 'win32')('validates both paths before writing', () => {
  symlinkSync(join(dir, 'absent'), settings)
  expect(() => configure(dir, '192.0.2.55', 35769)).toThrow()
  expect(existsSync(engine)).toBe(false)
})
// A restarted Pod sandbox runs the init container again on the emptyDir it already filled.
function stageTwice([shell, flags, script]: string[]) {
  const hook = mkdtempSync(join(dir, 'hook-'))
  const bin = mkdtempSync(join(dir, 'bin-'))
  for (const build of ['first', 'second']) {
    writeFileSync(join(bin, 'deno'), build, { mode: 0o755 })
    execFileSync(shell, [flags, script.replaceAll('/hook/', hook + '/')], {
      env: { ...process.env, PATH: bin + ':' + process.env.PATH },
      stdio: 'pipe',
    })
    expect(readFileSync(join(hook, 'deno'), 'utf8')).toBe(build)
    expect(statSync(join(hook, 'deno')).mode & 0o777).toBe(0o555)
  }
}
it('wires the immutable pidfd hook exclusively to games and preserves PVCs across profiles', () => {
  const code = readFileSync('deploy/k3s/base/stop-game.ts', 'utf8')
  const id = 'astro-game-stop-' + createHash('sha256').update(code).digest('hex').slice(0, 16)
  for (const overlay of [
    'single-node',
    'multi-node',
    'single-node-direct-provisioning',
    'single-node-playit-provisioning',
    'multi-node-direct-provisioning',
  ]) {
    const path = 'deploy/k3s/overlays/' + overlay
    const docs = parseAllDocuments(execFileSync('kubectl', ['kustomize', path], { encoding: 'utf8' })).map(
      (d) => d.toJS(),
    )
    expect(docs.find((r) => r.kind === 'ConfigMap' && r.metadata.name === id)).toMatchObject({
      immutable: true,
      data: { 'stop-game.ts': code },
    })
    const games = docs.filter((r) => r.kind === 'StatefulSet')
    expect(games.length).toBe(2)
    if (overlay.endsWith('-provisioning')) {
      const template = JSON.parse(readFileSync(path + '/template.json', 'utf8'))
      expect(template.revision).toBe(
        JSON.parse(readFileSync(path + '/config.json', 'utf8')).provisioning.template_revision,
      )
      games.push(template.resources.at(-1))
    }
    for (const game of games) {
      expect(game.spec.persistentVolumeClaimRetentionPolicy).toEqual({
        whenDeleted: 'Retain',
        whenScaled: 'Retain',
      })
      const pod = game.spec.template.spec
      expect(pod.terminationGracePeriodSeconds).toBe(120)
      expect(pod.shareProcessNamespace).toBeFalsy()
      expect(pod.volumes.find((x: any) => x.name === 'game-stop').configMap.name).toBe(id)
      const stage = pod.initContainers.find((c: any) => c.name === 'stage-stop')
      expect(stage.image).toMatch(/@sha256:/)
      // Root ignores file modes, so the old command would pass there too.
      if (process.platform !== 'win32' && process.getuid?.() !== 0) stageTwice(stage.command)
      for (const c of pod.containers) {
        if (c.name === 'game') {
          expect(c.lifecycle.preStop.exec.command.at(-1)).toBe('/etc/astro-stop/stop-game.ts')
          expect(
            c.volumeMounts.filter((v: any) => v.name.startsWith('game-stop')).every((v: any) => v.readOnly),
          ).toBe(true)
        } else {
          expect(c.lifecycle).toBeUndefined()
          expect(c.volumeMounts.some((v: any) => v.name.startsWith('game-stop'))).toBe(false)
        }
      }
    }
  }
}, 30000)
