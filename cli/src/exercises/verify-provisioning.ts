/** Verify durable provisioning only on a disposable K3s fixture. */
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual as equal } from 'node:util'
import { Command, Option } from 'commander'
import { parse, validate, revision, INVENTORY, type Resource } from '../inventory-pool.js'
import { Management, UnexpectedStatus, addCredentials, type Credentials } from './management-client.js'
import { fixtureId } from './provisioning-response-gate.js'
import { probeSource } from './verify-relay.js'

export const WORLD_NS = 'astro-servers'
export const ROUTER_NS = 'astro-router'
export const REGISTRATION = 'astroneerservers.games.astroneer-cluster.github.io'
export const UID_LABEL = 'games.astroneer-cluster.github.io/registration-uid'
const INSTANCE_LABEL = 'app.kubernetes.io/instance'
export type Client = Pick<Management, 'request' | 'operator' | 'viewer'>
type Fixture = Credentials & { kubeconfig: string; context: string; kubeSystemUid: string }
export type PairOptions = Fixture & {
  profile: 'playit' | 'direct-v1'
  slot: string[]
  server?: string[]
  probePod?: string
  timeout: number
}

export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message)
}

export function execute(command: string[], args: string[], timeout: number, input?: string) {
  try {
    return execFileSync(command[0], [...command.slice(1), ...args], {
      encoding: 'utf8',
      timeout,
      input,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch {
    throw Error('Fixture kubectl failed. Inspect the isolated context and any held policies before retrying.')
  }
}
export function kubectl(command: string[], ...args: string[]) {
  return execute(command, ['--request-timeout=20s', ...args], 25000)
}
export function resource(command: string[], namespace: string, kind: string, name: string): any {
  const output = kubectl(
    command,
    '-n',
    namespace,
    'get',
    kind + '/' + name,
    '--ignore-not-found=true',
    '-o',
    'json',
  )
  return output.trim() ? JSON.parse(output) : null
}
export function members(command: string[], namespace: string, kinds: string, selector: string): Resource[] {
  const output = kubectl(command, '-n', namespace, 'get', kinds, '-l', selector, '-o', 'json')
  const { items } = JSON.parse(output)
  ensure(Array.isArray(items), 'Expected a Kubernetes resource list')
  return items
}

export async function forwardedIngress<T>(
  command: string[],
  callback: (port: number) => Promise<T>,
): Promise<T> {
  const child = spawn(
    command[0],
    [
      ...command.slice(1),
      '-n',
      'kube-system',
      'port-forward',
      '--address=127.0.0.1',
      'service/traefik',
      ':443',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
  )
  const lines = createInterface({ input: child.stdout })
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const fail = () => reject(Error('Isolated Ingress forwarding failed'))
      const timer = setTimeout(fail, 20000)
      child.once('error', fail)
      child.once('close', () => {
        clearTimeout(timer)
        fail()
      })
      lines.once('line', (line) => {
        clearTimeout(timer)
        const match = /^Forwarding from 127\.0\.0\.1:(\d+)\s/.exec(line)
        if (!match) return fail()
        resolve(Number(match[1]))
      })
    })
    return await callback(port)
  } finally {
    lines.close()
    child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    await closed
    clearTimeout(timer)
  }
}

export async function retry<T>(request: () => Promise<T>, deadline: number) {
  for (;;) {
    try {
      return await request()
    } catch (error) {
      const temporary =
        error instanceof UnexpectedStatus
          ? [502, 503, 504].includes(error.status)
          : error instanceof Error &&
            (('code' in error &&
              ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH'].includes(
                String(error.code),
              )) ||
              error.message === 'Management request timed out')
      if (!temporary || performance.now() >= deadline) throw error
    }
    await sleep(500)
  }
}

export function fixtureOptions(name: string) {
  return addCredentials(new Command(name))
    .requiredOption('--context <name>', 'Disposable k3d-astroneer-provisioning-* context')
    .requiredOption('--kubeconfig <path>')
    .requiredOption('--kube-system-uid <uid>')
}
export function append(value: string, prior: string[] = []) {
  return [...prior, value]
}
export function pairOptions(name: string, timeout: number) {
  return fixtureOptions(name)
    .requiredOption('--slot <id>', 'Free fixture slot, repeat as needed', append)
    .addOption(new Option('--profile <profile>').choices(['playit', 'direct-v1']).default('playit'))
    .option('--timeout <seconds>', 'Verification deadline in seconds', Number, timeout)
}
export function selectPair(opts: PairOptions, count: number) {
  ensure(
    opts.slot.length === count &&
      new Set(opts.slot).size === count &&
      Number.isSafeInteger(opts.timeout) &&
      opts.timeout > 0,
    `Select ${count} free fixture slot(s) and a positive timeout`,
  )
  if (opts.probePod !== undefined)
    ensure(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(opts.probePod), 'Invalid probe Pod')
  const servers =
    opts.server ??
    Array.from({ length: 2 }, () => 'provisioning-' + randomUUID().replaceAll('-', '').slice(0, 12))
  ensure(servers.length === 2 && new Set(servers).size === 2, 'Select two distinct test server IDs')
  return servers
}
export async function onFixture<T>(
  opts: Fixture,
  servers: string[],
  work: (client: Management, command: string[]) => Promise<T>,
) {
  ensure(
    /^k3d-astroneer-provisioning-[A-Za-z0-9._-]+$/.test(opts.context),
    'Use a separate provisioning test context',
  )
  ensure(
    servers.every((s) => fixtureId.test(s)),
    'Use fresh fixture IDs prefixed provisioning-',
  )
  ensure(opts.kubeconfig.trim() && opts.kubeSystemUid.trim(), 'Use the fixture kubeconfig and expected UID')
  const command = ['kubectl', '--kubeconfig', opts.kubeconfig, '--context', opts.context]
  const uid = kubectl(command, 'get', 'namespace', 'kube-system', '-o', 'jsonpath={.metadata.uid}')
  ensure(uid === opts.kubeSystemUid, 'Cluster UID does not match the disposable test context')
  return forwardedIngress(command, (port) => work(new Management(opts, '127.0.0.1', port), command))
}

export function inventory(command: string[]): Record<string, Resource> {
  const config = resource(command, WORLD_NS, 'configmap', INVENTORY)
  ensure(config, 'Missing isolated inventory')
  const data = parse(config.data['reservations.json'])
  validate(data)
  return Object.fromEntries(data.slots.map((slot: Resource) => [slot.id, slot]))
}
export function freeSlots(command: string[], slots: string[], profile: string) {
  const before = inventory(command)
  ensure(
    slots.every(
      (id) =>
        Object.hasOwn(before, id) &&
        !('owner' in before[id]) &&
        (before[id].ingress ?? 'direct-v1') === profile,
    ),
    `Provide free, isolated ${profile} test slots`,
  )
  return before
}
export function origin(slot: Resource): [string, number] {
  return 'ingress' in slot ? [slot.originService, slot.originServicePort] : [slot.id + '-relay', slot.port]
}
export async function verifyPublicChecker(client: Client, server: string, deadline: number) {
  for (const endpoint of ['status', 'players']) {
    const path = `/api/${server}/${endpoint}`
    await client.request('GET', path, 401)
    await client.request('GET', path, 403, client.viewer)
    const [body] = await retry(() => client.request('GET', path, 200, client.operator), deadline)
    if (endpoint === 'status')
      ensure(
        body.server_id === server && body.server_name === server && body.local.state === 'ready',
        `Invalid public checker status for ${server}`,
      )
    else ensure(equal(body, []), `Mock world ${server} should have no players`)
  }
}

export function checkResults(scenario: string, operations: Record<string, Resource>) {
  const names = Object.keys(operations)
  ensure(names.length === 2, 'Expected exactly two public operations')
  const ready = names.filter(
    (name) => operations[name].state === 'succeeded' && operations[name].stage === 'start_server',
  )
  if (scenario === 'two-worlds') {
    ensure(ready.length === 2, 'Two registrations must complete first start')
    const endpoints = ready.map((name) => operations[name].endpoint)
    ensure(
      endpoints.every((e) => e?.ipv4 && e.port) &&
        new Set(endpoints.map((e) => e.ipv4 + ':' + e.port)).size === 2,
      'Expected two distinct client endpoints',
    )
  } else {
    ensure(scenario === 'last-slot' && ready.length === 1, 'Only one registration can reserve the last slot')
    const loser = operations[names.find((name) => name !== ready[0])!]
    ensure(
      loser.state === 'failed' &&
        loser.stage === 'reserve_endpoint' &&
        loser.error?.code === 'no_ingress_slot' &&
        !('endpoint' in loser),
      'Last-slot loser must fail before workload preparation',
    )
  }
  return ready
}

export function proof(
  command: string[],
  server: string,
  operation: Resource,
  allowedSlots: string[],
): Resource {
  const registration = resource(command, WORLD_NS, REGISTRATION, server)
  ensure(registration, `${server} registration missing`)
  const uid = registration.metadata.uid
  const status = registration.status
  ensure(
    uid && registration.spec.operationId === operation.operation_id,
    `${server} receipt does not match registration`,
  )
  ensure(
    status.state === operation.state &&
      status.stage === operation.stage &&
      status.errorCode === operation.error?.code,
    `${server} public result differs from registration`,
  )
  ensure(
    (status.externalJoin ?? 'unverified') === 'unverified',
    'Mock fixture must not claim an external join',
  )
  const owned = Object.values(inventory(command)).filter((slot) => slot.owner?.uid === uid)
  const workloads = members(
    command,
    WORLD_NS,
    'configmaps,statefulsets,services,persistentvolumeclaims,pods',
    UID_LABEL + '=' + uid,
  )
  if (operation.state === 'failed') {
    ensure(!owned.length && !workloads.length, `${server} loser acquired resources`)
    for (const [kind, name] of [
      ['statefulset', server],
      ['pvc', `saved-${server}-0`],
      ['configmap', server + '-config'],
      ['service', server + '-pods'],
      ['service', server + '-game'],
      ['service', server + '-checker'],
    ]) {
      ensure(!resource(command, WORLD_NS, kind, name), `Unexpected named ${kind}/${name}`)
    }
    return { registration_uid: uid }
  }
  ensure(owned.length === 1, `${server} did not acquire exactly one slot`)
  const [slot] = owned
  ensure(
    allowedSlots.includes(slot.id) && slot.owner.serverId === server,
    `${server} slot has unexpected owner or origin`,
  )
  const endpoint = { ipv4: slot.ipv4, port: slot.port }
  ensure(
    equal(endpoint, operation.endpoint) && equal(endpoint, status.endpoint),
    `${server} endpoint mismatch`,
  )
  const game = resource(command, WORLD_NS, 'service', server + '-game')
  ensure(
    game?.spec.ports.some(
      (p: Resource) => p.port === slot.gameServicePort && p.targetPort === 'game' && p.protocol === 'UDP',
    ),
    `${server} game Service port mismatch`,
  )
  ensure(
    status.resourcesPrepared === true && status.routeRevision === revision(slot),
    `${server} did not record an approved route`,
  )
  ensure(
    status.startupOperationId?.startsWith('router-'),
    `${server} first-start operation was not persisted`,
  )
  const claim = resource(command, WORLD_NS, 'pvc', `saved-${server}-0`)
  const sts = resource(command, WORLD_NS, 'statefulset', server)
  const pods = workloads.filter((item) => item.kind === 'Pod')
  ensure(sts?.spec.replicas === 1 && pods.length === 1, `${server} must run exactly one Pod`)
  ensure(
    claim?.status.phase === 'Bound' && claim.metadata.labels[UID_LABEL] === uid,
    `${server} needs its own bound claim`,
  )
  const [pod] = pods
  ensure(
    pod.metadata.uid && sts.metadata.uid && claim.metadata.uid,
    'Missing Pod UID, workload UID or claim UID',
  )
  ensure(
    pod.spec.volumes.some((v: Resource) => v.persistentVolumeClaim?.claimName === claim.metadata.name),
    `${server} Pod is not using its claim`,
  )
  ensure(
    pod.spec.containers.some((c: Resource) =>
      c.ports?.some(
        (p: Resource) => p.name === 'game' && p.protocol === 'UDP' && p.containerPort === slot.port,
      ),
    ),
    `${server} game Pod port mismatch`,
  )
  return {
    registration_uid: uid,
    api_operation_id: operation.operation_id,
    router_operation_id: status.startupOperationId,
    slot: slot.id,
    route_revision: status.routeRevision,
    statefulset_uid: sts.metadata.uid,
    pod_uid: pod.metadata.uid,
    pvc_uid: claim.metadata.uid,
  }
}

export function verifyUdp(
  command: string[],
  probePod: string,
  assignments: Record<string, Resource>,
  blocked: string[] = [],
) {
  const slots = inventory(command)
  const destinations = Object.entries(assignments).map(([server, { slot }]) => {
    const [name, port] = origin(slots[slot])
    return [server, name + '.' + ROUTER_NS + '.svc', port]
  })
  const invoke = `
const {lookup} = await import('node:dns/promises')
const [targets,blocked] = JSON.parse(process.argv[2])
const destinations = await Promise.all(targets.map(async ([server,host,port]) =>
  [server,[(await lookup(host,{family:4})).address,port]]))
await probe(destinations,blocked)
`
  execute(
    command,
    [
      '-n',
      ROUTER_NS,
      'exec',
      '-i',
      probePod,
      '--',
      'node',
      '--input-type=module',
      '-',
      JSON.stringify([destinations, blocked]),
    ],
    25000,
    probeSource + invoke,
  )
}
async function lifecycle(client: Client, server: string, action: string, deadline: number) {
  const key = { 'Idempotency-Key': 'fixture-' + randomUUID() }
  const [, location] = await retry(
    () => client.request('POST', `/api/${server}/${action}`, [202, 200], client.operator, undefined, key),
    deadline,
  )
  ensure(
    location && location.startsWith(`/api/${server}/operations/router-`),
    `${server} missing Router operation`,
  )
  while (performance.now() < deadline) {
    const [op] = await retry(() => client.request('GET', location, 200, client.operator), deadline)
    if (op.state === 'succeeded') return
    ensure(['queued', 'running'].includes(op.state), `${server} ${action} failed`)
    await sleep(1000)
  }
  throw Error(`${server} ${action} exceeded the verification deadline`)
}
export function restartApi(command: string[]) {
  kubectl(command, '-n', ROUTER_NS, 'rollout', 'restart', 'deployment/astro-api')
  execute(command, ['-n', ROUTER_NS, 'rollout', 'status', 'deployment/astro-api', '--timeout=120s'], 130000)
}

export function receipt(server: string, result: Resource, location: string | undefined): string {
  ensure(
    typeof result.operation_id === 'string' &&
      /^api-[a-z0-9-]+$/.test(result.operation_id) &&
      result.server_id === server &&
      location === `/api/${server}/operations/${result.operation_id}`,
    `${server} returned an invalid receipt`,
  )
  return location
}
async function run(
  client: Client,
  command: string[],
  servers: string[],
  args: PairOptions & { scenario: string },
): Promise<Resource> {
  const before = freeSlots(command, args.slot, args.profile)
  for (const name of servers) {
    ensure(
      !resource(command, WORLD_NS, REGISTRATION, name) &&
        !members(
          command,
          WORLD_NS,
          'statefulsets,services,persistentvolumeclaims,pods',
          INSTANCE_LABEL + '=' + name,
        ).length,
      'Test server IDs must be unused',
    )
  }
  const [a, b] = servers
  const keys = Object.fromEntries(servers.map((s) => [s, { 'Idempotency-Key': 'fixture-' + randomUUID() }]))
  const path = '/api/servers'
  const body = { server_id: a }
  await client.request('POST', path, 401, undefined, body, { ...keys[a], Cookie: 'fixture=unauthenticated' })
  await client.request('POST', path, 403, client.viewer, body, keys[a])
  await client.request('POST', path, 400, client.operator, body)
  await client.request('POST', path, 400, client.operator, { ...body, port: 8777 }, keys[a])
  const deadline = performance.now() + args.timeout * 1000
  async function create(server: string) {
    const [result, location] = await retry(
      () => client.request('POST', path, [202, 200], client.operator, { server_id: server }, keys[server]),
      deadline,
    )
    return receipt(server, result, location)
  }
  const [original, duplicate, other] = await Promise.all([create(a), create(a), create(b)])
  ensure(original === duplicate && original !== other, 'Concurrent acceptance lost request identity')
  await client.request('POST', path, 409, client.operator, body, { 'Idempotency-Key': randomUUID() })
  const locations = { [a]: original, [b]: other }
  const uids = Object.fromEntries(
    servers.map((name) => [name, resource(command, WORLD_NS, REGISTRATION, name).metadata.uid]),
  )
  await client.request('GET', `/api/${b}/operations/${original.split('/').at(-1)}`, 404, client.operator)
  restartApi(command)
  for (const name of servers)
    ensure((await create(name)) === locations[name], 'Replacing API lost an accepted request')
  const operations: Record<string, Resource> = {}
  while (Object.keys(operations).length < servers.length) {
    ensure(performance.now() < deadline, 'Timed out waiting for a durable terminal result')
    for (const server of servers.filter((name) => !operations[name])) {
      const [op] = await retry(() => client.request('GET', locations[server], 200, client.operator), deadline)
      ensure(
        op.external_join === 'unverified' && op.server_id === server,
        'Fixture must not report external readiness',
      )
      if (['succeeded', 'failed'].includes(op.state)) operations[server] = op
    }
    if (Object.keys(operations).length < servers.length) await sleep(1000)
  }
  const ready = checkResults(args.scenario, operations)
  const resources = Object.fromEntries(
    servers.map((name) => [name, proof(command, name, operations[name], args.slot)]),
  )
  ensure(
    servers.every((name) => resources[name].registration_uid === uids[name]),
    'A registration UID changed during recovery',
  )
  ensure(
    new Set(ready.map((name) => resources[name].pvc_uid)).size === ready.length,
    'Fixture claims overlap',
  )
  for (const name of servers) {
    const [replay, location] = await client.request(
      'POST',
      path,
      200,
      client.operator,
      { server_id: name },
      keys[name],
    )
    ensure(
      location === locations[name] && equal(replay, operations[name]),
      'Terminal response changed on replay',
    )
  }
  const after = inventory(command)
  for (const id of Object.keys(before))
    ensure(args.slot.includes(id) || equal(before[id], after[id]), 'Unrelated inventory slots changed')
  return { scenario: args.scenario, operations, resources }
}
export async function main(argv: string[]) {
  const args = pairOptions('verify-provisioning', 1050)
    .description('Exercise a disposable K3s provisioning fixture and replace its API Pods')
    .addOption(new Option('--scenario <scenario>').choices(['two-worlds', 'last-slot']).makeOptionMandatory())
    .option('--server <name>', 'Authorized test server ID, repeat twice', append)
    .option('--probe-pod <name>', 'Isolated UDP probe Pod with Node.js')
    .option('--verify-lifecycle', 'Stop and restart each ready mock world')
    .option('--verify-checker', 'Check public checker reads')
    .parse(argv, { from: 'user' })
    .opts<PairOptions & { scenario: string; verifyLifecycle?: boolean; verifyChecker?: boolean }>()
  const servers = selectPair(args, args.scenario === 'last-slot' ? 1 : 2)
  ensure(
    !args.verifyLifecycle || (args.server && args.probePod),
    'Lifecycle requires preauthorized --server IDs and an authorized UDP --probe-pod',
  )
  ensure(!args.verifyChecker || args.server, 'Checker requires preauthorized --server IDs')
  const evidence = await onFixture(args, servers, async (client, command) => {
    const result = await run(client, command, servers, args)
    const routes = Object.fromEntries(
      Object.entries(result.resources as Record<string, Resource>).filter(([, item]) => item.slot),
    )
    if (args.verifyChecker) {
      for (const server of Object.keys(routes))
        await verifyPublicChecker(client, server, performance.now() + args.timeout * 1000)
      result.public_checker = 'passed'
    }
    if (args.probePod) {
      verifyUdp(command, args.probePod, routes)
      result.mock_udp = 'passed'
      if (args.verifyLifecycle) {
        result.mock_restarts = {}
        for (const [server, before] of Object.entries(routes)) {
          const deadline = performance.now() + args.timeout * 1000
          await lifecycle(client, server, 'stop', deadline)
          verifyUdp(command, args.probePod, routes, [server])
          await lifecycle(client, server, 'start', deadline)
          const after = proof(command, server, result.operations[server], args.slot)
          ensure(before.pod_uid !== after.pod_uid, 'Restart did not replace the stopped Pod')
          ensure(
            equal({ ...before, pod_uid: after.pod_uid }, after),
            'Restart changed durable registration, route, operation or claim identity',
          )
          verifyUdp(command, args.probePod, routes)
          result.mock_restarts[server] = { replacement_pod_uid: after.pod_uid }
        }
      }
    }
    return result
  })
  console.log(JSON.stringify(evidence, null, 2))
}
