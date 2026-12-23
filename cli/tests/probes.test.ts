import { createHash } from 'node:crypto'
import { test, expect, vi } from 'vitest'

const server = 'provisioning-good'
const api = 'api-d2b63c17-e567-437d-8561-fd75aac44e8d'
const router = 'router-593c12a4-2467-4321-b41a-2f99a69863c9'
const revision = 'sha256:' + 'a'.repeat(64)
const endpoint = { ipv4: '192.0.2.3', port: 35769 }
const identity = {
  registration_uid: 'registration-uid',
  api_operation_id: api,
  router_operation_id: router,
  route_revision: revision,
  binding_revision: revision,
  slot: 'slot-03',
  deadline: '2026-12-20T12:15:00Z',
  resources: { ['StatefulSet/' + server]: 'workload-uid' },
  pvc: { uid: 'claim-uid', volume: 'bound-volume', owner_uid: 'registration-uid', phase: 'Bound' },
}

test('rejects unsafe cluster and ambiguous target selection before accessing kubectl', async () => {
  const verify = await import('../src/exercises/verify-provisioning.js')
  const recover = await import('../src/exercises/verify-provisioning-recovery.js')
  const failures = await import('../src/exercises/verify-provisioning-failures.js')
  const args = [
    '--host',
    'astro.example.test',
    '--operator',
    'op',
    '--viewer',
    'viewer',
    '--kubeconfig',
    'fixture',
    '--kube-system-uid',
    'uid',
    '--context',
  ]
  const scenarios = ['--scenario', 'two-worlds', '--slot', 'slot-03', '--slot', 'slot-04']
  const pair = [
    '--server',
    server,
    '--server',
    'provisioning-other',
    '--probe-pod',
    'probe',
    ...scenarios.slice(2),
  ]
  await expect(verify.main([...args, 'production', ...scenarios])).rejects.toThrow(/context/)
  await expect(recover.main([...args, 'production', ...pair])).rejects.toThrow(/context/)
  await expect(
    failures.main([...args, 'production', '--server', server, '--scenario', 'deny']),
  ).rejects.toThrow(/context/)
  const ctx = 'k3d-astroneer-provisioning-e2e'
  await expect(verify.main([...args, ctx, ...scenarios, '--verify-lifecycle'])).rejects.toThrow(/authorized/)
  await expect(verify.main([...args, ctx, ...scenarios, '--verify-checker'])).rejects.toThrow(/authorized/)
  await expect(
    verify.main([...args, ctx, ...scenarios, '--server', server, '--server', server]),
  ).rejects.toThrow(/IDs/)
  await expect(verify.main([...args, ctx, ...scenarios.slice(0, -1), 'slot-03'])).rejects.toThrow(/slot/)
  await expect(recover.main([...args, ctx, ...pair, '--response-gate-pod', 'unrelated'])).rejects.toThrow(
    /gate/,
  )
  await expect(failures.main([...args, ctx, '--server', 'factory', '--scenario', 'deny'])).rejects.toThrow(
    /IDs/,
  )
})

test('transient rollout responses may retry, permission failures may not', async () => {
  const { retry } = await import('../src/exercises/verify-provisioning.js')
  const { UnexpectedStatus } = await import('../src/exercises/management-client.js')
  const list = [502, 503, 504]
  const request = async () => {
    const status = list.shift()
    if (status) throw new UnexpectedStatus('/api/servers', status, [202, 200])
    return 'replayed'
  }
  expect(await retry(request, performance.now() + 5000)).toBe('replayed')
  list.push(403)
  await expect(retry(request, performance.now() + 5000)).rejects.toMatchObject({ status: 403 })
  list.push(503)
  await expect(retry(request, performance.now() - 1)).rejects.toMatchObject({ status: 503 })
})
test('last-slot loser must fail before preparation and two-world endpoints must differ', async () => {
  const { checkResults } = await import('../src/exercises/verify-provisioning.js')
  const ready = { state: 'succeeded', stage: 'start_server', endpoint }
  const exhausted = { state: 'failed', stage: 'reserve_endpoint', error: { code: 'no_ingress_slot' } }
  expect(checkResults('last-slot', { a: ready, b: exhausted })).toEqual(['a'])
  for (const ops of [
    { a: ready, b: ready },
    { a: exhausted, b: exhausted },
    { a: ready, b: { ...exhausted, stage: 'prepare_resources' } },
    { a: ready, b: { ...exhausted, endpoint } },
  ]) {
    expect(() => checkResults('last-slot', ops)).toThrow()
  }
  expect(
    checkResults('two-worlds', { a: ready, b: { ...ready, endpoint: { ...endpoint, port: 35770 } } }),
  ).toEqual(['a', 'b'])
  expect(() => checkResults('two-worlds', { a: ready, b: ready })).toThrow(/distinct/)
})

test('rejecting a bad request covers auth, idempotency, malformed IDs and a fresh legacy key', async () => {
  const { rejectInvalidCreates } = await import('../src/exercises/verify-provisioning-failures.js')
  const request = vi.fn(async () => [{}, undefined] as [object, undefined])
  await rejectInvalidCreates({ request, operator: 'operator', viewer: 'viewer' }, server)
  const requests = request.mock.calls as unknown as any[][]
  expect(requests.every(([method, path]) => method === 'POST' && path === '/api/servers')).toBe(true)
  expect(requests.map((r) => r[2])).toEqual([401, 403, 400, 400, 400, 400, 409])
  expect(requests[0][5]).toHaveProperty('Cookie')
  expect(requests[1][3]).toBe('viewer')
  expect(requests[2][5]?.['Idempotency-Key']).toBeUndefined()
  expect(requests[6][4]).toEqual({ server_id: 'factory' })
  expect(
    requests.slice(0, -1).some((r) => r[5]?.['Idempotency-Key'] === requests[6][5]['Idempotency-Key']),
  ).toBe(false)
})
test('public failure must match registration and expose only public fields', async () => {
  const { checkFailure } = await import('../src/exercises/verify-provisioning-failures.js')
  const code = 'admission_denied'
  const status = {
    endpoint,
    stage: 'prepare_resources',
    state: 'failed',
    errorCode: code,
    externalJoin: 'unverified',
  }
  const result = {
    server_id: server,
    operation_id: api,
    stage: status.stage,
    state: status.state,
    error: { code },
    external_join: 'unverified',
    endpoint,
  }
  checkFailure(result, server, api, code, endpoint, status)
  for (const change of [
    { endpoint: undefined },
    { operation_id: 'other' },
    { server_id: 'second' },
    { state: 'running' },
    { error: { code, internal: 'private' } },
    { error: { code: 'resource_conflict' } },
    { stage: 'install_route' },
    { token: 'private' },
    { external_join: 'verified' },
    { endpoint: { ...endpoint, ipv4: '192.0.2.13' } },
    { endpoint: { ...endpoint, port: -1 } },
  ]) {
    expect(() => checkFailure({ ...result, ...change }, server, api, code, endpoint, status)).toThrow()
  }
  for (const change of [
    { endpoint: { ...endpoint, port: 1 } },
    { state: 'running' },
    { errorCode: 'resource_conflict' },
    { stage: 'install_route' },
  ]) {
    expect(() => checkFailure(result, server, api, code, endpoint, { ...status, ...change })).toThrow()
  }
})
test('admission fault covers only API-created fixture StatefulSets', async () => {
  const { denyWorkload } = await import('../src/exercises/verify-provisioning-failures.js')
  const { spec } = denyWorkload(server, 'test-policy')
  expect(spec.matchConstraints.resourceRules).toEqual([
    { apiGroups: ['apps'], apiVersions: ['v1'], operations: ['CREATE'], resources: ['statefulsets'] },
  ])
  for (const item of ['astro-servers', server, 'system:serviceaccount:astro-router:astro-api'])
    expect(spec.matchConditions[0].expression).toContain(item)
})

test('evidence must match exactly one Router first start and its durable binding', async () => {
  const { checkStartEvidence } = await import('../src/exercises/verify-provisioning-recovery.js')
  const digest = createHash('sha256')
    .update('provision-start:' + api)
    .digest()
  const operation = {
    initial: true,
    operation: { server_id: server, operation_id: router, action: 'start' },
    requests: [{ actor: 'astro-provisioner', key_digest: [...digest] }],
  }
  const state = {
    binding: {
      registration_uid: identity.registration_uid,
      route_revision: revision,
      api_operation_id: api,
      statefulset_uid: 'workload-uid',
    },
    lifecycle: { server_id: server, operations: [operation] },
  }
  const event = {
    server_id: server,
    decision: 'dropped',
    status: 202,
    key_sha256: digest.toString('hex'),
    registration_uid: identity.registration_uid,
    operation_id: router,
    route_revision: revision,
  }
  checkStartEvidence(server, identity, state, event)
  for (const change of [
    { operation_id: 'other' },
    { status: 500 },
    { route_revision: 'other' },
    { key_sha256: 'other' },
  ]) {
    expect(() => checkStartEvidence(server, identity, state, { ...event, ...change })).toThrow()
  }
  state.lifecycle.operations.push(operation)
  expect(() => checkStartEvidence(server, identity, state, event)).toThrow(/exactly one/)
})
test('recovery allows a new binding only for a formerly missing or unbound claim', async () => {
  const { checkFirstStartIdentity } = await import('../src/exercises/verify-provisioning-recovery.js')
  for (const [change, reason] of [
    [{ pvc: null }, 'PVC UID'],
    [{ pvc: { ...identity.pvc, uid: 'replacement-claim' } }, 'PVC UID'],
    [{ pvc: { ...identity.pvc, volume: 'replacement-volume' } }, 'bound volume'],
    [{ resources: { ['StatefulSet/' + server]: 'replacement-workload' } }, 'resources'],
    [{ registration_uid: 'other' }, 'registration_uid'],
    [{ router_operation_id: 'other' }, 'Router operation ID'],
  ] as const) {
    expect(() => checkFirstStartIdentity(identity, { ...identity, ...change }, 'final')).toThrow(reason)
  }
  checkFirstStartIdentity({ ...identity, pvc: null, router_operation_id: null }, identity, 'final')
  checkFirstStartIdentity(
    { ...identity, pvc: { ...identity.pvc, volume: null, phase: 'Pending' } },
    identity,
    'final',
  )
})
test('after all stage holds check both earlier identities and the original gate Pod', async () => {
  const { checkRecovery } = await import('../src/exercises/verify-provisioning-recovery.js')
  const lost = {
    dropped: { operation_id: router },
    identity_before_release: { ...identity, router_operation_id: null },
  }
  const changed = { ...identity, pvc: { ...identity.pvc, uid: 'new-claim' } }
  checkRecovery(identity, identity, lost, 'gate', 'gate')
  expect(() => checkRecovery(identity, identity, lost, 'gate', 'new-gate')).toThrow(/gate Pod changed/)
  expect(() => checkRecovery(changed, changed, lost, 'gate', 'gate')).toThrow(
    /releasing the response gate.*PVC UID/,
  )
  expect(() =>
    checkRecovery(
      identity,
      { ...identity, pvc: { ...identity.pvc, volume: 'replacement-volume' } },
      lost,
      'gate',
      'gate',
    ),
  ).toThrow(/start_server restart.*bound volume/)
})
