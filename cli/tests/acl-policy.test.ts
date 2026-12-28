import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import { active, network, parsePolicy, plan, verify } from '../src/acl-policy.js'

const fixture = JSON.parse(readFileSync('scripts/k3s/fixtures/ip-acl.json', 'utf8'))
const [factory, second] = fixture.worlds
const now = Date.parse(fixture.now)

it('counts unexpired entries, handles exact expiry and masks network bits', () => {
  expect(active(factory.entries, now)).toBe(2)
  expect(active(second.entries, now)).toBe(0)
  expect(network('203.0.113.7')).toBe('203.0.113.7/32')
  expect(network('255.255.255.255/1')).toBe('128.0.0.0/1')
  expect(network('198.51.100.11/29')).toBe('198.51.100.8/29')
})

it.each([
  '192.0.2.1/0',
  '192.0.2.1/01',
  '192.0.2.1/33',
  '192.0.2.1/32/',
  '192.0.2.01',
  '192.0.2.256',
  '::1',
  '192.0.2.1 ',
  '',
])('refuses invalid IPv4 input %j', (value) => {
  expect(() => plan(second, { action: 'add', value }, now)).toThrow()
})
it.each([
  '2029-12-31T23:59:59Z',
  fixture.now,
  '2030-02-30T00:00:00Z',
  '2030-01-02T00:00:00.001Z',
  '2030-01-02T00:00:00+00:00',
])('rejects expired or invalid timestamps %s', (expiresAt) => {
  expect(() => plan(second, { action: 'add', value: '192.0.2.1', expiresAt }, now)).toThrow()
})
it('keeps expired entries visible and denies duplicate or foreign IDs', () => {
  expect(parsePolicy('factory', factory)).toEqual(factory)
  expect(() => plan(factory, { action: 'add', value: '192.0.2.3' }, now)).toThrow()
  expect(() => plan(second, { action: 'remove', value: factory.entries[0].entry_id }, now)).toThrow()
  expect(() => plan(factory, { action: 'mode', value: 'public' }, now)).toThrow()
})
it('accepts same-mode acknowledgement without a revision bump and refuses changes to retained entries', () => {
  const same = plan(factory, { action: 'mode', value: 'allowlist' }, now)
  expect(verify(factory, same, factory)).toEqual(factory)
  expect(() => verify(factory, same, { ...factory, entries: factory.entries.slice(1) })).toThrow()
  expect(() => verify(factory, same, { ...factory, desired_revision: 10, applied_revision: 10 })).toThrow()
})
it('rejects noncanonical networks, duplicate entries, unknown data, and falsely applied policies', () => {
  const [first] = factory.entries
  for (const invalid of [
    { ...factory, entries: [first, first] },
    { ...factory, entries: [{ ...first, cidr: '203.0.113.7/24' }] },
    { ...factory, desired_revision: 2 ** 53 },
    { ...factory, applied_revision: 7 },
    { ...factory, status: 'pending' },
    { ...factory, extra: 'private' },
    { ...fixture.rewritten.get, mode: 'open' },
  ])
    expect(() => parsePolicy('factory', invalid)).toThrow()
})
