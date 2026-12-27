import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installer } from '../src/delete-install.js'

const routes = [
  { server_id: 'factory', endpoint: '192.0.2.1:37727', listener_port: 37727, game_service_port: 37727 },
  { server_id: 'moon', endpoint: '192.0.2.1:64419', listener_port: 64419, game_service_port: 64419 },
]
let home: string
let file: string
const original =
  'SERVER_COUNT=2\nSERVER_1_ID=factory\nPORT_factory=37727\nSERVER_2_ID=moon\nPORT_moon=64419\n'
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'astro-delete-install-'))
  mkdirSync(join(home, 'setup'))
  file = join(home, 'setup', 'servers.env')
  writeFileSync(file, original)
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

it('previews without writes, renumbers survivors and keeps retired endpoints after the last deletion', () => {
  const apply = installer(home, 'factory', routes)
  expect(readFileSync(file, 'utf8')).toBe(original)
  apply()
  expect(readFileSync(file, 'utf8')).toBe(
    'SERVER_COUNT=1\nSERVER_1_ID=moon\nPORT_moon=64419\nVIEWER_ID=factory\nRETIRED_factory=37727\n',
  )
  installer(home, 'moon', [routes[1]])()
  expect(readFileSync(file, 'utf8')).toBe('SERVER_COUNT=0\nVIEWER_ID=factory\nRETIRED_factory=37727\nRETIRED_moon=64419\n')
})

it('rejects unknown or inconsistent inventory and refuses concurrent edits', () => {
  expect(() => installer(home, 'factory', [routes[0]])).toThrow()
  expect(() => installer(home, 'other', routes)).toThrow()
  expect(() => installer(home, 'factory', [{ ...routes[0], listener_port: 22 }, routes[1]])).toThrow()
  const apply = installer(home, 'factory', routes)
  writeFileSync(file, original + 'SERVER_1_ID=another\n')
  expect(apply).toThrow()
  expect(() => installer(home, 'factory', routes)).toThrow()
  expect(readFileSync(file, 'utf8')).toBe(original + 'SERVER_1_ID=another\n')
})

it('refuses a missing inventory or a link to an unrelated file', () => {
  rmSync(file)
  expect(() => installer(home, 'factory', routes)).toThrow()
  const other = join(home, 'other')
  writeFileSync(other, original)
  symlinkSync(other, file)
  expect(() => installer(home, 'factory', routes)).toThrow()
  expect(readFileSync(other, 'utf8')).toBe(original)
})
