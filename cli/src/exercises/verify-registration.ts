import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { Command } from 'commander'
import { assets } from '../assets.js'

type Run = (args: string[], body: any) => { status: number | null; stderr: string; stdout: string }
export function checkRegistration(run: Run) {
  function write(verb: string, body: unknown, flags: string[] = [], invalid = false) {
    const args = [verb, ...flags, '-f', '-', '-o', 'json']
    if (invalid) args.push('--dry-run=server')
    const result = run(args, body)
    if (invalid) {
      if (!result.status || !/invalid/i.test(result.stderr))
        throw Error('Expected a schema rejection from ' + verb)
      return
    }
    if (result.status !== 0) throw Error('Registration ' + verb + ' failed')
    return JSON.parse(result.stdout)
  }
  const registration = JSON.parse(
    readFileSync(join(assets, 'scripts/k3s/fixtures/registration.json'), 'utf8'),
  )
  const name = 'contract-' + randomUUID().replaceAll('-', '').slice(0, 16)
  const spec = registration.spec
  registration.metadata.name = spec.serverId = name
  spec.operationId = 'api-' + randomUUID()
  const invalidFields = {
    serverId: 'different-name',
    creator: 'bad actor',
    idempotencyKeyDigest: 'not-a-digest',
    templateRevision: '',
    operationId: 'api-123',
    acceptedAt: 'invalid',
  }
  for (const [field, value] of Object.entries(invalidFields)) {
    write('create', { ...registration, spec: { ...spec, [field]: value } }, [], true)
  }
  for (const id of ['servers', '1invalid', 'a'.repeat(41)]) {
    write(
      'create',
      { ...registration, metadata: { ...registration.metadata, name: id }, spec: { ...spec, serverId: id } },
      [],
      true,
    )
  }
  const pending = { state: 'pending', stage: 'reserve_endpoint', deadline: '2026-12-19T12:15:00Z' }
  const created = write('create', { ...registration, status: pending })
  if ('status' in created || !created.metadata.uid)
    throw Error('Initial create must allocate a UID and discard status')
  console.log('Created isolated test registration astroneerservers.games.astroneer-cluster.github.io/' + name)
  const dry = ['--dry-run=server'],
    sub = ['--subresource=status'],
    drySub = [...sub, ...dry]
  // Same instant in another timezone must be accepted. A changed instant is immutable.
  write('replace', { ...created, spec: { ...spec, acceptedAt: '2026-12-19T21:00:00+09:00' } }, dry)
  for (const change of [{ creator: 'other' }, { acceptedAt: '2026-12-19T21:00:01+09:00' }]) {
    write('replace', { ...created, spec: { ...spec, ...change } }, [], true)
  }
  let updated = write('replace', { ...created, status: pending }, sub)
  const expected = { ...pending, externalJoin: 'unverified', resourcesPrepared: false }
  if (!same(updated.status, expected) || !same(updated.spec, spec))
    throw Error('Status defaults or persisted request fields differ')
  for (const change of [
    { stage: 'install_route' },
    { state: 'succeeded' },
    { state: 'failed' },
    { errorCode: 'resource_conflict' },
    { resourcesPrepared: true },
    { endpoint: { ipv4: '999.0.0.1', port: 8777 } },
    { endpoint: { ipv4: '192.0.2.5', port: 0 } },
    { endpoint: { ipv4: '192.0.2.5', port: 65536 } },
  ])
    write('replace', { ...updated, status: { ...pending, ...change } }, sub, true)
  const ready = {
    ...expected,
    state: 'succeeded',
    stage: 'start_server',
    resourcesPrepared: true,
    endpoint: { ipv4: '192.0.2.5', port: 8777 },
    routeRevision: 'test-route-1',
  }
  updated = write('replace', { ...updated, status: ready }, dry)
  if (!same(updated.status, expected)) throw Error('Ordinary writes changed the status subresource')
  const result = write('replace', { ...updated, status: ready, spec: { ...spec, creator: 'other' } }, drySub)
  if (!same(result.status, ready) || !same(result.spec, spec))
    throw Error('Status update changed the request or failed to record the route')
  for (const port of [1, 35769, 65535]) {
    const status = { ...ready, endpoint: { ipv4: '192.0.2.5', port } }
    const result = write('replace', { ...updated, status }, drySub)
    if (!same(result.status, status) || !same(result.spec, spec))
      throw Error('Status update failed to record a valid UDP port')
  }
  write(
    'replace',
    { ...updated, status: { ...pending, state: 'failed', errorCode: 'no_ingress_slot' } },
    drySub,
  )
  console.log('Verified request validation, immutable spec, status isolation, failure and route readiness.')
}

export async function main(argv: string[]) {
  const { context } = new Command()
    .name('verify-registration')
    .description('Create a registration on an isolated cluster with provisioning disabled.')
    .requiredOption('--context <name>')
    .parse(argv, { from: 'user' })
    .opts<{ context: string }>()
  if (!context.trim() || context.startsWith('-')) throw Error('An isolated test context is required')
  checkRegistration((args, body) =>
    spawnSync('kubectl', ['--context', context, '-n', 'astro-servers', ...args], {
      input: JSON.stringify(body),
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    }),
  )
}
