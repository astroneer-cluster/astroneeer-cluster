import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { validate, revision, owned, parse, merge } from '../../deploy/k3s/base/provisioning/inventory.ts'

const fixture = (name: string) => JSON.parse(readFileSync('scripts/k3s/fixtures/' + name + '.json', 'utf8'))
const registry = JSON.parse(readFileSync('deploy/k3s/base/management/registry.json', 'utf8'))
const direct = 'sha256:4f869d4f472e11047c633097472045c06dc51379a006ed8e6d6c83abffbf7171'
const playit = 'sha256:58996174fa49988129b2eea84abb7183d2a5d6d31a5da8612d04ed2473145c8a'
it('distinguishes duplicate escaped keys, non-integral JSON syntax and nested keys', () => {
  for (const raw of [
    '{"version":2,"ver\\u0073ion":2}',
    '{"slots":[{"id":"a","id":"b"}]}',
    '{"port":8777.0}',
    '{"port":1e2}',
  ])
    expect(() => parse(raw)).toThrow()
  expect(parse('{"s":"{\\"key\\":1}","items":[{"s":1},{"s":2}]}')).toEqual({
    s: '{"key":1}',
    items: [{ s: 1 }, { s: 2 }],
  })
})
it.each([
  ['reservations', direct],
  ['reservations-v2', playit],
])('validates the shared %s fixtures, identity and route revision', (name, digest) => {
  const pool = fixture(name)
  validate(pool)
  const assigned = pool.slots[2],
    record = fixture('first-start').registration
  expect(pool.slots.filter((s: any) => !s.owner).map((s: any) => s.id)).toEqual(['slot-04'])
  expect(pool.slots.filter((s: any) => s.owner?.kind === 'registration')).toEqual([assigned])
  expect(assigned.owner.serverId).toBe(fixture('registration').spec.serverId)
  expect(revision(assigned)).toBe(digest)
  const document = pool.version === 1 ? 'docs/SPEC.md' : 'docs/design/playit-endpoint-v2.md'
  expect(readFileSync(document, 'utf8')).toContain(digest)
  record.status.routeRevision = digest
  record.status.endpoint = { ipv4: assigned.ipv4, port: assigned.port }
  expect(owned(pool, record)).toEqual(assigned)
  const desired = structuredClone(pool)
  delete desired.slots[2].owner
  expect(merge(null, desired, registry)).toEqual(desired)
  expect(merge(pool, desired, registry)).toEqual(pool)
  expect(desired.slots[2]).not.toHaveProperty('owner')
  expect(() => merge(null, pool, registry)).toThrow()
  desired.slots[0].owner.serverId = 'other'
  expect(() => merge(pool, desired, registry)).toThrow()
  record.metadata.uid = 'replaced'
  expect(() => owned(pool, record)).toThrow()
  record.metadata.uid = assigned.owner.uid
  assigned.gameServicePort = 8777
  expect(() => owned(pool, record)).toThrow()
})
it('keeps both static endpoints and permits shared Playit IP only for distinct tunnels and ports', () => {
  const legacy = fixture('reservations'),
    pool = fixture('reservations-v2')
  expect(pool.slots.slice(0, 2).map((s: any) => s.owner.serverId)).toEqual(['factory', 'second'])
  for (const [i, slot] of pool.slots.slice(0, 2).entries()) {
    expect(slot).toMatchObject({ ...legacy.slots[i], ingress: 'direct' })
    expect(slot).not.toHaveProperty('tunnelId')
  }
  expect(pool.slots.slice(2).map((s: any) => [s.ipv4, s.port])).toEqual([
    ['192.0.2.3', 35769],
    ['192.0.2.3', 35770],
  ])
  delete pool.slots[2].owner
  expect(() => merge(legacy, pool, registry)).toThrow()
  legacy.slots.length = 2
  expect(merge(legacy, pool, registry)).toEqual(pool)
  expect(() => merge(pool, legacy, registry)).toThrow()
})
it('rejects malformed, ambiguous or conflicting inventory before use', () => {
  const pool = fixture('reservations-v2')
  for (const key of [
    'id',
    'listenerPort',
    'tunnelId',
    'originServicePort',
    'gameServicePort',
    'gamePodPort',
    'advertisedPort',
    'port',
  ]) {
    const copy = structuredClone(pool)
    copy.slots[2][key] = pool.slots[3][key]
    expect(() => validate(copy)).toThrow()
  }
  for (const change of [
    { ipv4: '192.0.2.1' },
    { owner: null },
    { unexpected: true },
    { gameServicePort: '35769' },
    { listenerPort: 0 },
    { advertisedPort: 65536 },
    { ingress: 'other' },
    { originService: 'bad/name' },
    { tunnelId: '00000000-0000-0000-0000-000000000000' },
    { id: 'servers' },
    { owner: { kind: 'registration', serverId: 'a', uid: 'a\nb' } },
  ]) {
    const copy = structuredClone(pool)
    Object.assign(copy.slots[2], change)
    expect(() => validate(copy)).toThrow()
  }
})
