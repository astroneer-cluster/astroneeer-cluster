/** Verify an API denial and foreign claim on a disposable K3s fixture. */
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { Option } from 'commander'
import type { Resource } from '../inventory-pool.js'
import {
  WORLD_NS,
  REGISTRATION,
  ensure,
  resource,
  inventory,
  receipt,
  retry,
  fixtureOptions,
  onFixture,
  type Client,
} from './verify-provisioning.js'
import {
  create,
  holdStage,
  installPolicy,
  registration,
  awaitResult,
  durableIdentity,
  stageReady,
} from './verify-provisioning-recovery.js'
import { fixtureId } from './provisioning-response-gate.js'
import type { Credentials } from './management-client.js'

const path = '/api/servers'
function newKey() {
  return { 'Idempotency-Key': 'fixture-' + randomUUID() }
}
export async function rejectInvalidCreates(client: Client, server: string) {
  const body = { server_id: server }
  const key = newKey()
  await client.request('POST', path, 401, undefined, body, { ...key, Cookie: 'fixture=unauthenticated' })
  await client.request('POST', path, 403, client.viewer, body, key)
  await client.request('POST', path, 400, client.operator, body)
  await client.request('POST', path, 400, client.operator, body, { 'Idempotency-Key': 'invalid key' })
  await client.request('POST', path, 400, client.operator, { ...body, port: 8777 }, key)
  await client.request('POST', path, 400, client.operator, { server_id: 'servers' }, key)
  await client.request('POST', path, 409, client.operator, { server_id: 'factory' }, newKey())
}
export function checkFailure(
  result: Resource,
  server: string,
  operation: string,
  code: string,
  slot: Resource,
  status: Resource,
) {
  const endpoint = { ipv4: slot.ipv4, port: slot.port }
  const expected = {
    server_id: server,
    operation_id: operation,
    stage: 'prepare_resources',
    state: 'failed',
    error: { code },
    external_join: 'unverified',
    endpoint,
  }
  ensure(equal(result, expected), `${server} returned an unexpected public failure`)
  ensure(
    equal(status.endpoint, endpoint) &&
      status.stage === expected.stage &&
      status.state === expected.state &&
      status.errorCode === code &&
      status.externalJoin === expected.external_join,
    `${server} registration differs from the public failure`,
  )
}
export function denyWorkload(server: string, name: string) {
  ensure(fixtureId.test(server), 'Select a disposable provisioning fixture')
  return {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingAdmissionPolicy',
    metadata: { name },
    spec: {
      failurePolicy: 'Fail',
      matchConstraints: {
        resourceRules: [
          { apiGroups: ['apps'], apiVersions: ['v1'], operations: ['CREATE'], resources: ['statefulsets'] },
        ],
      },
      matchConditions: [
        {
          name: 'fixture-only',
          expression: `request.namespace == '${WORLD_NS}' && object.metadata.name == '${server}' && request.userInfo.username == 'system:serviceaccount:astro-router:astro-api'`,
        },
      ],
      validations: [{ expression: 'false', message: 'Fixture denies one StatefulSet' }],
    },
  }
}

async function exercise(client: Client, command: string[], server: string, scenario: string) {
  const claim = `saved-${server}-0`
  const workload = [
    ['statefulset', server],
    ['pod', server + '-0'],
  ]
  const names = [
    [REGISTRATION, server],
    ['pvc', claim],
    ['configmap', server + '-config'],
    ...workload,
    ...['game', 'pods', 'checker'].map((suffix) => ['service', server + '-' + suffix]),
  ]
  for (const [kind, name] of names)
    ensure(!resource(command, WORLD_NS, kind, name), 'Use a fresh fixture server')
  const before = inventory(command)
  ensure(
    Object.values(before).some((slot) => !('owner' in slot)),
    'No free slots',
  )
  await rejectInvalidCreates(client, server)
  ensure(!registration(command, server), 'Rejected create registered the server')
  const foreign = scenario === 'foreign-pvc'
  let foreignUid: string | undefined
  if (foreign) {
    create(command, {
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      metadata: { name: claim, namespace: WORLD_NS },
      spec: {
        accessModes: ['ReadWriteOnce'],
        storageClassName: '',
        resources: { requests: { storage: '1Mi' } },
        volumeName: 'absent-' + randomUUID(),
      },
    })
    foreignUid = resource(command, WORLD_NS, 'pvc', claim).metadata.uid
    ensure(foreignUid, 'Missing foreign claim UID')
  }
  const key = newKey()
  const body = { server_id: server }
  const deadline = performance.now() + 180000
  function submit(status: number) {
    return retry(() => client.request('POST', path, status, client.operator, body, key), deadline)
  }
  const release = foreign
    ? undefined
    : installPolicy(
        command,
        denyWorkload(server, 'provisioning-denial-' + randomUUID().replaceAll('-', '').slice(0, 12)),
      )
  let op: string, location: string, result: Resource
  try {
    const resume = holdStage(command, server, 'reserve_endpoint')
    try {
      const [accepted, url] = await submit(202)
      location = receipt(server, accepted, url)
      op = accepted.operation_id
      await awaitResult(client, server, location, deadline, 'reserve_endpoint', () =>
        stageReady(command, server, 'reserve_endpoint'),
      )
      await client.request('GET', location, 404, client.viewer)
      const [replay, same] = await submit(202)
      ensure(same === location && replay.operation_id === op, 'Active replay changed operation')
      for (const action of ['start', 'stop'])
        await client.request('POST', `/api/${server}/${action}`, 409, client.operator, undefined, key)
      await client.request('POST', path, 409, client.operator, body, newKey())
    } finally {
      resume()
    }
    result = await awaitResult(
      client,
      server,
      location,
      deadline,
      'prepare_resources',
      (value) => value.state === 'failed',
    )
  } finally {
    release?.()
  }
  const code = foreign ? 'resource_conflict' : 'admission_denied'
  const identity = durableIdentity(command, server)
  ensure(
    Object.hasOwn(before, identity.slot) &&
      !('owner' in before[identity.slot]) &&
      identity.api_operation_id === op &&
      identity.router_operation_id === null,
    'Failed request lost its reservation or started a game',
  )
  checkFailure(result, server, op, code, before[identity.slot], registration(command, server).status)
  if (foreign) {
    ensure(
      identity.pvc?.uid === foreignUid &&
        identity.pvc.owner_uid === null &&
        !Object.keys(identity.resources).length,
      'Conflicting claim was replaced or adopted',
    )
  } else {
    ensure(
      `Service/${server}-game` in identity.resources && identity.pvc === null,
      'Expected retained service and no claim',
    )
  }
  for (const [kind, name] of workload)
    ensure(!resource(command, WORLD_NS, kind, name), 'Unexpected game workload')
  ensure(
    equal(await submit(200), [result, location]) && equal(durableIdentity(command, server), identity),
    'Failure or retained resources changed on replay',
  )
  const after = inventory(command)
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (id) => !equal(before[id], after[id]),
  )
  ensure(equal(changed, [identity.slot]), 'Unrelated inventory changed')
  return { scenario, error: code, slot: identity.slot, retained: true }
}

export async function main(argv: string[]) {
  const args = fixtureOptions('verify-provisioning-failures')
    .description('Inject one disposable fixture admission denial or foreign PVC')
    .requiredOption('--server <name>')
    .addOption(new Option('--scenario <scenario>').choices(['deny', 'foreign-pvc']).makeOptionMandatory())
    .parse(argv, { from: 'user' })
    .opts<
      Credentials & {
        context: string
        kubeconfig: string
        kubeSystemUid: string
        server: string
        scenario: string
      }
    >()
  const result = await onFixture(args, [args.server], (client, command) =>
    exercise(client, command, args.server, args.scenario),
  )
  console.log(JSON.stringify(result, null, 2))
}
