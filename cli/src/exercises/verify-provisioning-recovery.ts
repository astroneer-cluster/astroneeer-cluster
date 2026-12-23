/** Replace API Pods at durable checkpoints, optionally dropping a committed Router reply first. */
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual as equal } from 'node:util'
import { revision, type Resource } from '../inventory-pool.js'
import {
  WORLD_NS,
  ROUTER_NS,
  REGISTRATION,
  UID_LABEL,
  ensure,
  execute,
  kubectl,
  resource,
  members,
  inventory,
  freeSlots,
  origin,
  proof,
  receipt,
  retry,
  restartApi,
  verifyUdp,
  verifyPublicChecker,
  pairOptions,
  append,
  selectPair,
  onFixture,
  type PairOptions,
  type Client,
} from './verify-provisioning.js'
import { fixtureId } from './provisioning-response-gate.js'

const stages = ['reserve_endpoint', 'prepare_resources', 'install_route', 'start_server']
const gateLabel = 'provisioning-response-gate'
const gateState = '/tmp/response-gate'

export function create(command: string[], manifest: Resource) {
  execute(command, ['create', '-f', '-'], 30000, JSON.stringify(manifest))
}

export function installPolicy(command: string[], policy: Resource) {
  const name = policy.metadata.name
  const deletePolicy = () => kubectl(command, 'delete', 'validatingadmissionpolicy/' + name)
  create(command, policy)
  try {
    create(command, {
      apiVersion: policy.apiVersion,
      kind: 'ValidatingAdmissionPolicyBinding',
      metadata: { name },
      spec: { policyName: name, validationActions: ['Deny'] },
    })
  } catch (error) {
    deletePolicy()
    throw error
  }
  return () => {
    try {
      kubectl(command, 'delete', 'validatingadmissionpolicybinding/' + name)
    } finally {
      deletePolicy()
    }
  }
}

export function holdStage(command: string[], server: string, stage: string) {
  ensure(fixtureId.test(server) && stages.includes(stage), 'Invalid provisioning stage hold')
  const name =
    'provisioning-fixture-' + stage.replaceAll('_', '-') + '-' + randomUUID().replaceAll('-', '').slice(0, 10)
  const [kind, ...group] = REGISTRATION.split('.')
  return installPolicy(command, {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingAdmissionPolicy',
    metadata: { name },
    spec: {
      failurePolicy: 'Fail',
      matchConstraints: {
        resourceRules: [
          {
            apiGroups: [group.join('.')],
            apiVersions: ['v1alpha1'],
            operations: ['UPDATE'],
            resources: [kind + '/status'],
          },
        ],
      },
      matchConditions: [
        {
          name: 'fixture-registration',
          expression: `request.namespace == '${WORLD_NS}' && request.name == '${server}' && has(oldObject.status) && oldObject.status.stage == '${stage}'`,
        },
      ],
      validations: [
        {
          expression: `object.status.stage == '${stage}' && object.status.state != 'succeeded'`,
          message: 'Fixture holds this stage',
        },
      ],
    },
  })
}

function apiPodUids(command: string[]): Set<string> {
  return new Set(
    members(command, ROUTER_NS, 'pods', 'app.kubernetes.io/name=astro-api').map((pod) => pod.metadata.uid),
  )
}
async function replaceApi(command: string[]) {
  const before = apiPodUids(command)
  ensure(before.size >= 2, 'The fixture needs at least two API Pods')
  restartApi(command)
  const deadline = performance.now() + 45000
  do {
    const after = apiPodUids(command)
    if (before.size === after.size && [...after].every((uid) => !before.has(uid))) return [...after].sort()
    await sleep(500)
  } while (performance.now() < deadline)
  throw Error('The rollout did not replace all API Pods')
}
export function registration(command: string[], server: string) {
  return resource(command, WORLD_NS, REGISTRATION, server)
}

export function durableIdentity(command: string[], server: string): Resource {
  const record = registration(command, server)
  const status = record.status ?? {}
  const uid = record.metadata.uid
  ensure(uid, 'Missing registration UID')
  const slots = Object.values(inventory(command)).filter((slot) => slot.owner?.uid === uid)
  ensure(slots.length <= 1, `${server} acquired multiple slots`)
  const [slot] = slots
  if (slot)
    ensure(
      slot.owner.kind === 'registration' && slot.owner.serverId === server,
      `${server} reservation has an unexpected owner`,
    )
  const binding = slot ? revision(slot) : null
  ensure(
    !('routeRevision' in status) || status.routeRevision === binding,
    `${server} recorded revision differs from reserved route`,
  )
  const claim = resource(command, WORLD_NS, 'pvc', `saved-${server}-0`)
  const resources = members(command, WORLD_NS, 'configmaps,statefulsets,services', UID_LABEL + '=' + uid)
  return {
    registration_uid: uid,
    api_operation_id: record.spec.operationId,
    deadline: status.deadline ?? null,
    slot: slot?.id ?? null,
    binding_revision: binding,
    route_revision: status.routeRevision ?? null,
    router_operation_id: status.startupOperationId ?? null,
    resources: Object.fromEntries(resources.map((r) => [r.kind + '/' + r.metadata.name, r.metadata.uid])),
    pvc: claim
      ? {
          uid: claim.metadata.uid,
          volume: claim.spec.volumeName ?? null,
          owner_uid: claim.metadata.labels?.[UID_LABEL] ?? null,
          phase: claim.status.phase,
        }
      : null,
  }
}

export async function awaitResult(
  client: Client,
  server: string,
  location: string,
  deadline: number,
  stage: string,
  predicate: (result: Resource) => boolean,
): Promise<Resource> {
  while (performance.now() < deadline) {
    const [result] = await retry(() => client.request('GET', location, 200, client.operator), deadline)
    ensure(
      result.server_id === server && result.external_join === 'unverified',
      `${server} returned incorrect public identity or external state`,
    )
    if (result.stage === stage && predicate(result)) return result
    ensure(
      ['pending', 'running'].includes(result.state) &&
        stages.includes(result.stage) &&
        stages.indexOf(result.stage) <= stages.indexOf(stage),
      `${server} passed or failed the expected stage ${stage}`,
    )
    await sleep(500)
  }
  throw Error(`${server} did not reach the required evidence at ${stage}`)
}

function verifyReceipt(server: string, result: Resource, location: string | undefined, identity: Resource) {
  receipt(server, result, location)
  ensure(
    result.operation_id === identity.api_operation_id,
    `${server} public receipt and durable registration disagree`,
  )
}

export function stageReady(command: string[], server: string, stage: string) {
  const id = durableIdentity(command, server)
  switch (stage) {
    case 'reserve_endpoint':
      return id.deadline !== null && id.slot !== null
    case 'prepare_resources':
      return [
        `ConfigMap/${server}-config`,
        `ConfigMap/${server}-checker-ready`,
        `StatefulSet/${server}`,
        `Service/${server}-pods`,
        `Service/${server}-game`,
        `Service/${server}-checker`,
      ].every((key) => key in id.resources)
    case 'install_route':
      return id.route_revision !== null
    case 'start_server':
      return (
        id.router_operation_id !== null &&
        id.pvc?.phase === 'Bound' &&
        id.pvc.owner_uid === id.registration_uid &&
        !!id.pvc.volume
      )
    default:
      throw Error('Unexpected provisioning stage')
  }
}

function gateExec(command: string[], pod: string, ...args: string[]) {
  return kubectl(command, '-n', ROUTER_NS, 'exec', pod, '-c', 'response-gate', '--', ...args)
}
function gateEvents(command: string[], pod: string): Resource[] {
  const output = gateExec(
    command,
    pod,
    'node',
    '-e',
    "const fs=require('node:fs'), f=process.argv[1]; if(fs.existsSync(f))process.stdout.write(fs.readFileSync(f))",
    gateState + '/events.jsonl',
  )
  return output
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}
async function waitForGate(command: string[], pod: string, decision: string, deadline: number) {
  while (performance.now() < deadline) {
    const event = gateEvents(command, pod).find((event) => event.decision === decision)
    if (event) return event
    await sleep(500)
  }
  throw Error(`The response gate did not log a ${decision} reply`)
}

function routerSlotState(command: string[], identity: Resource) {
  const config = resource(command, ROUTER_NS, 'configmap', 'astro-router-slot-state-' + identity.slot)
  ensure(config, 'The Router slot state is missing')
  return JSON.parse(config.data['state.json'])
}

export function checkStartEvidence(server: string, identity: Resource, state: Resource, event: Resource) {
  const digest = createHash('sha256')
    .update('provision-start:' + identity.api_operation_id, 'ascii')
    .digest()
  const expected = {
    registration_uid: identity.registration_uid,
    api_operation_id: identity.api_operation_id,
    route_revision: identity.route_revision,
    statefulset_uid: identity.resources['StatefulSet/' + server],
  }
  const lifecycle = state.lifecycle
  ensure(
    expected.statefulset_uid && equal(state.binding, expected) && lifecycle.server_id === server,
    'The durable Router slot binding differs from the registration',
  )
  ensure(lifecycle.operations.length === 1, 'Expected exactly one durable Router operation')
  const [initial] = lifecycle.operations
  const op = initial.operation
  ensure(
    initial.initial === true &&
      op.server_id === server &&
      op.action === 'start' &&
      equal(initial.requests, [{ actor: 'astro-provisioner', key_digest: [...digest] }]),
    'The durable Router operation does not match the original provisioning request',
  )
  ensure(
    event.server_id === server &&
      [200, 202].includes(event.status) &&
      event.key_sha256 === digest.toString('hex') &&
      event.registration_uid === identity.registration_uid &&
      event.route_revision === identity.route_revision &&
      event.operation_id === op.operation_id,
    'The observed reply differs from the durable Router operation',
  )
}

export function checkFirstStartIdentity(previous: Resource, current: Resource, checkpoint: string) {
  for (const key of [
    'registration_uid',
    'api_operation_id',
    'deadline',
    'slot',
    'binding_revision',
    'route_revision',
    'resources',
  ])
    ensure(equal(previous[key], current[key]), checkpoint + ' changed ' + key)
  if (previous.router_operation_id !== null)
    ensure(
      previous.router_operation_id === current.router_operation_id,
      checkpoint + ' changed the Router operation ID',
    )
  if (!previous.pvc) return
  ensure(current.pvc && current.pvc.uid === previous.pvc.uid, checkpoint + ' changed the PVC UID')
  if (previous.pvc.volume)
    ensure(current.pvc.volume === previous.pvc.volume, checkpoint + ' changed the bound volume')
  if (previous.pvc.owner_uid !== null)
    ensure(
      current.pvc.owner_uid === previous.pvc.owner_uid,
      checkpoint + ' changed the PVC registration owner',
    )
}

export function checkRecovery(
  held: Resource,
  final: Resource,
  lost?: Resource,
  gateUid?: string,
  currentGateUid?: string,
) {
  checkFirstStartIdentity(held, final, 'Final start after the start_server restart')
  if (!lost) return
  checkFirstStartIdentity(
    lost.identity_before_release,
    final,
    'Final start after releasing the response gate',
  )
  ensure(
    final.router_operation_id === lost.dropped.operation_id,
    'Final registration did not record the original committed Router operation',
  )
  ensure(gateUid && gateUid === currentGateUid, 'The response gate Pod changed during recovery')
}

async function verifyLostStart(
  command: string[],
  pod: string,
  server: string,
  deadline: number,
): Promise<Resource> {
  const lost = await waitForGate(command, pod, 'dropped', deadline)
  function beforeRelease() {
    const status = registration(command, server).status
    ensure(
      status.state === 'running' && status.stage === 'start_server' && status.startupOperationId == null,
      'The API already recorded a first-start operation while the gate was closed',
    )
    const identity = durableIdentity(command, server)
    ensure(identity.router_operation_id === null, 'The API learned the Router ID before release')
    checkStartEvidence(server, identity, routerSlotState(command, identity), lost)
    return identity
  }
  const before = beforeRelease()
  const old = apiPodUids(command)
  const replacement = await replaceApi(command)
  ensure(
    replacement.every((uid) => !old.has(uid)),
    'The lost-response rollout retained an old API Pod',
  )
  const after = beforeRelease()
  checkFirstStartIdentity(before, after, 'API replacement before releasing the response gate')
  gateExec(
    command,
    pod,
    'node',
    '-e',
    "require('node:fs').writeFileSync(process.argv[1],'',{flag:'wx'})",
    gateState + '/release',
  )
  const forwarded = await waitForGate(command, pod, 'forwarded', deadline)
  checkStartEvidence(server, after, routerSlotState(command, after), forwarded)
  console.error('Dropped a committed Router reply and replaced all API Pods')
  return {
    dropped: lost,
    forwarded,
    original_api_pods: [...old].sort(),
    replacement_api_pods: replacement,
    identity_before_release: after,
  }
}

async function rejectOrigin<T>(command: string[], slot: Resource, work: () => Promise<T>) {
  const [name, port] = origin(slot)
  const service = resource(command, ROUTER_NS, 'service', name)
  const ports = service.spec.ports as Resource[]
  const matches = (p: Resource) => p.port === port && p.protocol === 'UDP'
  ensure(
    ports.filter(matches).length === 1 && service.metadata.uid,
    'Expected one unique fixture UDP port and service UID',
  )
  const index = ports.findIndex(matches)
  const original = ports[index].targetPort
  ensure(original != null, 'Missing fixture target port')
  const bad = original === 1 ? 2 : 1
  const portPath = '/spec/ports/' + index
  const targetPath = portPath + '/targetPort'
  function change(expected: string | number, value: string | number) {
    const patch = [
      { op: 'test', path: '/metadata/uid', value: service.metadata.uid },
      { op: 'test', path: portPath + '/port', value: port },
      { op: 'test', path: portPath + '/protocol', value: 'UDP' },
      { op: 'test', path: targetPath, value: expected },
      { op: 'replace', path: targetPath, value },
    ]
    kubectl(command, '-n', ROUTER_NS, 'patch', 'service/' + name, '--type=json', '-p', JSON.stringify(patch))
  }
  try {
    change(original, bad)
    return await work()
  } finally {
    const current = resource(command, ROUTER_NS, 'service', name)
    if (
      current?.metadata.uid === service.metadata.uid &&
      current.spec.ports.some((p: Resource) => matches(p) && p.targetPort === bad)
    )
      change(bad, original)
  }
}

type Options = PairOptions & { server: string[]; probePod: string; responseGatePod?: string }
async function run(client: Client, command: string[], args: Options) {
  const { server: servers, slot: slots, probePod: probe, responseGatePod: gate } = args
  freeSlots(command, slots, args.profile)
  ensure(
    servers.every((server) => !registration(command, server)),
    'Use new fixture IDs',
  )
  const [good, failing] = servers
  let gateUid: string | undefined
  if (gate) {
    const original = resource(command, ROUTER_NS, 'pod', gate)
    ensure(
      original?.metadata.labels?.['app.kubernetes.io/name'] === gateLabel && original.metadata.uid,
      'Select the test-only response gate Pod',
    )
    gateUid = original.metadata.uid
    ensure(!gateEvents(command, gate).length, 'Use a fresh response gate')
  }
  const keys = Object.fromEntries(
    servers.map((name) => [name, { 'Idempotency-Key': 'fixture-' + randomUUID() }]),
  )
  const deadline = performance.now() + args.timeout * 1000
  function submit(server: string, status: number) {
    return retry(
      () =>
        client.request('POST', '/api/servers', status, client.operator, { server_id: server }, keys[server]),
      deadline,
    )
  }
  function awaitStage(server: string, location: string, stage: string) {
    return awaitResult(
      client,
      server,
      location,
      deadline,
      stage,
      (result) => ['pending', 'running'].includes(result.state) && stageReady(command, server, stage),
    )
  }

  const restarts: Record<string, Resource> = {}
  let lost: Resource | undefined
  let location: string
  const holds = new Map<string, () => void>()
  try {
    for (const stage of stages) holds.set(stage, holdStage(command, good, stage))
    const [accepted, url] = await submit(good, 202)
    location = receipt(good, accepted, url)
    for (const stage of stages) {
      if (stage === 'start_server' && gate) lost = await verifyLostStart(command, gate, good, deadline)
      const result = await awaitStage(good, location, stage)
      const identity = durableIdentity(command, good)
      verifyReceipt(good, accepted, location, identity)
      verifyReceipt(good, result, location, identity)
      const replacements = await replaceApi(command)
      const [replay, replayLocation] = await submit(good, 202)
      verifyReceipt(good, replay, replayLocation, identity)
      ensure(replay.stage === result.stage, `Replay advanced unexpectedly at ${stage}`)
      ensure(equal(durableIdentity(command, good), identity), `Durable identity changed at ${stage}`)
      restarts[stage] = { identity, replacement_api_pods: replacements }
      console.error(`Replaced all API Pods and replayed receipt at ${stage}`)
      const release = holds.get(stage)!
      holds.delete(stage)
      release()
    }
  } finally {
    const failures = []
    for (const release of [...holds.values()].reverse()) {
      try {
        release()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length)
      throw new AggregateError(failures, 'Inspect and remove temporary fixture admission policies')
  }
  const ready = await awaitResult(
    client,
    good,
    location,
    deadline,
    'start_server',
    (result) => result.state === 'succeeded',
  )
  const final = durableIdentity(command, good)
  verifyReceipt(good, ready, location, final)
  checkRecovery(
    restarts.start_server.identity,
    final,
    lost,
    gateUid,
    gate ? resource(command, ROUTER_NS, 'pod', gate)?.metadata.uid : undefined,
  )
  if (lost && gate) {
    const state = routerSlotState(command, final)
    for (const event of gateEvents(command, gate)) checkStartEvidence(good, final, state, event)
    lost.verified_identity = final
  }
  const assignment = proof(command, good, ready, slots)
  await verifyPublicChecker(client, good, deadline)
  const release = holdStage(command, failing, 'start_server')
  try {
    const [accepted, url] = await submit(failing, 202)
    const failLocation = receipt(failing, accepted, url)
    const active = await awaitStage(failing, failLocation, 'start_server')
    const identity = durableIdentity(command, failing)
    verifyReceipt(failing, accepted, failLocation, identity)
    verifyReceipt(failing, active, failLocation, identity)
    ensure(
      slots.includes(identity.slot) && identity.slot !== assignment.slot,
      'Failure injection needs the second dedicated fixture origin',
    )
    const badSlot = inventory(command)[identity.slot]
    const routes = { [good]: assignment, [failing]: { slot: identity.slot } }
    await verifyPublicChecker(client, failing, deadline)
    verifyUdp(command, probe, routes)
    const failed = await rejectOrigin(command, badSlot, async () => {
      const result = await awaitResult(
        client,
        failing,
        failLocation,
        deadline,
        'start_server',
        (r) => r.state === 'failed' && r.error?.code === 'route_rejected',
      )
      verifyReceipt(failing, result, failLocation, identity)
      verifyUdp(command, probe, routes, [failing])
      return result
    })
    ensure(
      equal(durableIdentity(command, failing), identity),
      'Terminal failure changed the bound claim or resources',
    )
    const replacements = await replaceApi(command)
    const [replay, replayLocation] = await submit(failing, 200)
    verifyReceipt(failing, replay, replayLocation, identity)
    ensure(equal(replay, failed), 'Terminal failure changed on replay')
    ensure(equal(durableIdentity(command, failing), identity), 'API recovery changed the retained resources')
    ensure(equal(proof(command, good, ready, slots), assignment), 'Failure affected the other world')
    verifyUdp(command, probe, routes, [failing])
    return {
      profile: args.profile,
      restarts,
      public_checker: 'passed',
      mock_udp: 'passed',
      route_failure: { operation: failed, retained_identity: identity, replacement_api_pods: replacements },
      lost_initial_start_response: lost,
    }
  } finally {
    release()
  }
}

export async function main(argv: string[]) {
  const args = pairOptions('verify-provisioning-recovery', 840)
    .description('Hold stages, replace API Pods and inject a route failure on a disposable fixture')
    .requiredOption('--server <name>', 'Fixture server ID, repeat twice', append)
    .requiredOption('--probe-pod <name>')
    .option('--response-gate-pod <name>', 'Gate configured for the first server')
    .parse(argv, { from: 'user' })
    .opts<Options>()
  const servers = selectPair(args, 2)
  if (args.responseGatePod !== undefined)
    ensure(
      /^provisioning-response-gate(?:-[a-z0-9]+)*$/.test(args.responseGatePod),
      'Select the test-only response gate Pod',
    )
  const result = await onFixture(args, servers, (client, command) => run(client, command, args))
  console.log(JSON.stringify(result, null, 2))
}
