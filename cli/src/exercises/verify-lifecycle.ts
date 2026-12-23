import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Command } from 'commander'
import { Management, UnexpectedStatus, addCredentials, type Credentials } from './management-client.js'

type Client = Pick<Management, 'request' | 'operator' | 'viewer'>
async function awaitOperation(client: Client, path: string, timeout: number) {
  const deadline = performance.now() + timeout
  while (performance.now() < deadline) {
    const [op] = await client.request('GET', path, 200, client.operator)
    if (op.state === 'succeeded') return
    if (!['queued', 'running'].includes(op.state)) throw Error('Lifecycle operation failed')
    await delay(2000)
  }
  throw Error('Timed out polling lifecycle operation')
}
export async function exercise(client: Client, kubectl: (...args: string[]) => string) {
  const get = (namespace: string, resource: string) =>
    JSON.parse(kubectl('-n', namespace, 'get', resource, '-o', 'json'))
  const claim = () => get('astro-servers', 'pvc/saved-factory-0').metadata.uid
  const replicas = () => get('astro-servers', 'statefulset/factory').spec.replicas
  const ready = async (server: string) => {
    const [status] = await client.request('GET', '/api/' + server + '/status', 200, client.operator)
    if (status.server_id !== server || status.local.state !== 'ready')
      throw Error(server + ' checker is not ready')
  }
  if (replicas() !== 0) throw Error('Start this test with factory stopped')
  if (get('astro-router', 'deployment/astro-router-control').spec.strategy.type !== 'Recreate')
    throw Error('Select the single-controller lifecycle overlay')
  await ready('second')
  await client.request('GET', '/api/factory/status', 503, client.operator)
  const key = { 'Idempotency-Key': randomUUID() }
  const start = (status: number, token: string) =>
    client.request('POST', '/api/factory/start', status, token, undefined, key)
  await start(403, client.viewer)
  const [[operation, path], [duplicate, duplicatePath]] = await Promise.all([
    start(202, client.operator),
    start(202, client.operator),
  ])
  if (
    operation.server_id !== 'factory' ||
    !operation.operation_id?.startsWith('router-') ||
    !path ||
    path !== '/api/factory/operations/' + operation.operation_id ||
    path !== duplicatePath ||
    duplicate.server_id !== 'factory' ||
    duplicate.operation_id !== operation.operation_id
  )
    throw Error('Concurrent starts did not share a factory operation')
  await client.request('GET', path, 404, client.viewer)
  await awaitOperation(client, path, 930000)
  await ready('factory')
  const uid = claim()
  if (!uid) throw Error('Missing factory PVC identity')
  const stopKey = { 'Idempotency-Key': randomUUID() }
  const stop = (status: number) =>
    client.request('POST', '/api/factory/stop', status, client.operator, undefined, stopKey)
  const [receipt, stopPath] = await stop(202)
  if (
    !stopPath ||
    receipt.server_id !== 'factory' ||
    !receipt.operation_id?.startsWith('router-') ||
    stopPath !== '/api/factory/operations/' + receipt.operation_id
  )
    throw Error('Missing factory stop operation')
  await awaitOperation(client, stopPath, 330000)
  const rollout = ['-n', 'astro-router', 'rollout']
  kubectl(...rollout, 'restart', 'deployment/astro-router-control')
  kubectl(...rollout, 'status', 'deployment/astro-router-control', '--timeout=120s')
  // A Deployment can be available before kube-proxy installs its endpoint.
  const deadline = performance.now() + 30000
  for (;;) {
    try {
      const [replay, replayPath] = await stop(200)
      if (replayPath !== stopPath || replay.state !== 'succeeded')
        throw Error('Stop replay lost its operation after control restart')
      break
    } catch (error) {
      if (!(error instanceof UnexpectedStatus) || error.status !== 503 || performance.now() >= deadline)
        throw error
      await delay(1000)
    }
  }
  if (replicas() !== 0) throw Error('Controller restart lost the explicit stop')
  if (claim() !== uid) throw Error('Original factory PVC was replaced')
  await ready('second')
  console.log('Verified concurrent start, stop replay, PVC retention and second server availability.')
}
export async function main(argv: string[]) {
  const args = addCredentials(
    new Command()
      .name('verify-lifecycle')
      .description('Starts and stops factory and restarts control on an isolated test cluster.'),
  )
    .requiredOption('--context <name>', 'Isolated test cluster context')
    .parse(argv, { from: 'user' })
    .opts<Credentials & { context: string }>()
  if (!args.context.trim() || args.context.startsWith('-')) throw Error('A test context is required')
  const command = ['kubectl', '--context', args.context]
  const { forwardedIngress } = await import('./verify-provisioning.js')
  await forwardedIngress(command, (port) =>
    exercise(new Management(args, '127.0.0.1', port), (...params) => {
      try {
        return execFileSync(command[0], [...command.slice(1), ...params], {
          encoding: 'utf8',
          timeout: 140000,
          windowsHide: true,
          stdio: 'pipe',
        })
      } catch {
        throw Error('Unable to inspect lifecycle resources or restart test controller')
      }
    }),
  )
}
