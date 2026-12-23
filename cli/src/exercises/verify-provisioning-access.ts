/** Destructive fixture for an isolated cluster with provisioning writers disabled. */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Command } from 'commander'
import { assets } from '../assets.js'
import { context } from '../deploy.js'
import { API, CONTROL, active, render, verify } from '../admission-policy.js'
import {
  identifier,
  INVENTORY,
  owned,
  parse,
  requireCondition as ensure,
  revision,
  validate,
  type Resource,
} from '../inventory-pool.js'

type Options = {
  context: string
  clusterUid: string
  server: string
  slot: string
  template: string
  prepareOnly?: boolean
}
type Run = (args: string[], actor?: string, obj?: Resource, deny?: boolean) => Promise<any>
function kubectl(opts: Options): Run {
  return async (args, actor, obj, deny) => {
    const base = ['--context', context(opts.context), '--request-timeout=15s', '--namespace', 'astro-servers']
    if (actor) base.push('--as', actor)
    const result = spawnSync('kubectl', [...base, ...args], {
      encoding: 'utf8',
      input: obj ? JSON.stringify(obj) : undefined,
      timeout: 20000,
      windowsHide: true,
    })
    if (deny) {
      if (!result.status || !result.stderr?.includes('denied the request: Unapproved provisioning'))
        throw Error('Expected an explicit denial from the provisioning webhook')
      return
    }
    if (result.status !== 0) throw Error('Provisioning access check failed at ' + args[0] + ' ' + args[1])
    return result.stdout.trim() ? JSON.parse(result.stdout) : undefined
  }
}
function mutations(obj: Resource, server: string, slot: Resource): [string, unknown][] {
  if (obj.kind === 'StatefulSet') {
    const volumes = obj.spec.template.spec.volumes
    const secret = volumes.findIndex((v: Resource) => v.name === 'checker-health-tls')
    ensure(secret >= 0)
    return [
      ['spec.replicas', 1],
      ['spec.template.spec.hostNetwork', true],
      ['spec.template.spec.containers.0.image', 'unapproved'],
      ['spec.template.spec.containers.0.securityContext', { privileged: true }],
      ['spec.template.spec.volumes.0', { name: volumes[0].name, hostPath: { path: '/tmp' } }],
      ['spec.template.spec.volumes.' + secret + '.secret.secretName', 'unapproved'],
      ['spec.volumeClaimTemplates.0.spec.storageClassName', 'unapproved'],
    ]
  }
  if (obj.kind === 'Service') {
    const changes: [string, unknown][] = [['spec.selector', { invalid: 'selector' }]]
    if (obj.spec.ports) changes.push(['spec.type', 'NodePort'])
    if (obj.metadata.name === server + '-game')
      changes.push(['spec.ports.0.port', (slot.gameServicePort % 65535) + 1])
    return changes
  }
  return [['data.SERVER_PORT', '42']]
}

export async function exercise(opts: Options, run: Run = kubectl(opts)) {
  identifier(opts.server)
  identifier(opts.slot)
  context(opts.context)
  ensure(opts.clusterUid.trim())
  const template = parse(readFileSync(opts.template, 'utf8'))
  const get = (kind: string, name: string) =>
    run(['get', kind, name, '--ignore-not-found', '-o', 'json'], API)
  const namespace = await run(['get', 'namespace', 'kube-system', '-o', 'json'])
  ensure(namespace.metadata.uid === opts.clusterUid)
  const cm = await get('cm', INVENTORY)
  ensure(cm.metadata.resourceVersion && !cm.metadata.deletionTimestamp)
  const pool = parse(cm.data['reservations.json'])
  validate(pool)
  const slot = pool.slots.find((entry: Resource) => entry.id === opts.slot)
  ensure(slot && (pool.version === 1 || slot.ingress === 'playit'))
  let record = await get('astroneerserver', opts.server)
  async function persist(status: Resource) {
    ensure(record.metadata.uid && record.metadata.resourceVersion && !record.metadata.deletionTimestamp)
    const patch = [
      { op: 'test', path: '/metadata/uid', value: record.metadata.uid },
      { op: 'test', path: '/metadata/resourceVersion', value: record.metadata.resourceVersion },
      { op: 'add', path: '/status', value: status },
    ]
    record = await run(
      [
        'patch',
        'astroneerserver',
        opts.server,
        '--subresource=status',
        '--type=json',
        '-p',
        JSON.stringify(patch),
        '-o',
        'json',
      ],
      API,
    )
  }
  if (!record) {
    ensure(!slot.owner)
    const obj = parse(readFileSync(join(assets, 'scripts/k3s/fixtures/registration.json'), 'utf8'))
    obj.metadata.name = opts.server
    Object.assign(obj.spec, {
      serverId: opts.server,
      creator: 'admission-test',
      acceptedAt: new Date().toISOString(),
      templateRevision: template.revision,
      operationId: 'api-' + randomUUID(),
    })
    record = await run(['create', '-f', '-', '-o', 'json'], API, obj)
  }
  ensure(
    record.spec.creator === 'admission-test' &&
      record.spec.serverId === opts.server &&
      record.spec.templateRevision === template.revision,
  )
  if (!record.status)
    await persist({
      stage: 'reserve_endpoint',
      state: 'running',
      deadline: new Date(Date.parse(record.spec.acceptedAt) + 900000).toISOString(),
    })
  active(record)
  if (!slot.owner) {
    ensure(record.status.stage === 'reserve_endpoint')
    slot.owner = { kind: 'registration', serverId: opts.server, uid: record.metadata.uid }
    validate(pool)
    cm.data['reservations.json'] = JSON.stringify(pool)
    await run(['replace', '-f', '-', '-o', 'json'], API, cm)
  }
  ensure(slot.owner.uid === record.metadata.uid && slot.owner.serverId === opts.server)
  if (record.status.stage === 'reserve_endpoint')
    await persist({
      ...record.status,
      stage: 'prepare_resources',
      routeRevision: revision(slot),
      endpoint: { ipv4: slot.ipv4, port: slot.port },
    })
  owned(pool, record)
  const expected = render(template, record, slot)
  if (opts.prepareOnly) return ['Prepared disposable registration and reservation']
  const log: string[] = []
  if (record.status.stage === 'prepare_resources') {
    for (const obj of expected) {
      const current = await get(obj.kind, obj.metadata.name)
      if (current) {
        verify(current, obj)
        continue
      }
      for (const [path, value] of mutations(obj, opts.server, slot)) {
        const invalid = structuredClone(obj)
        const keys = path.split('.')
        const last = keys.pop()!
        const parent = keys.reduce((dest, key) => dest[key], invalid)
        parent[last] = value
        await run(['create', '-f', '-', '--dry-run=server'], API, invalid, true)
        log.push('Denied ' + obj.kind + ' ' + path)
      }
      verify(await run(['create', '-f', '-', '-o', 'json'], API, obj), obj)
      log.push('Approved ' + obj.kind + ' ' + obj.metadata.name)
    }
    await persist({ ...record.status, stage: 'start_server', resourcesPrepared: true })
  }
  ensure(record.status.stage === 'start_server' && record.status.resourcesPrepared === true)
  const scale = (replicas: number, deny = false) =>
    run(
      [
        'patch',
        'statefulset',
        opts.server,
        '--subresource=scale',
        '--type=merge',
        '-o',
        'json',
        '--dry-run=server',
        '-p',
        JSON.stringify({ spec: { replicas } }),
      ],
      CONTROL,
      undefined,
      deny,
    )
  await scale(0)
  await scale(1)
  await persist({ ...record.status, state: 'failed', errorCode: 'route_rejected' })
  await scale(1, true)
  log.push('Confirmed active scale and terminal denial. Keep all fixture resources until cluster disposal.')
  return log
}

export async function main(argv: string[]) {
  const opts = new Command('verify-provisioning-access')
    .description('Create a retained failed fixture on an isolated, writer-free test cluster.')
    .requiredOption('--context <name>')
    .requiredOption('--cluster-uid <uid>', 'Disposable kube-system UID')
    .requiredOption('--template <path>')
    .requiredOption('--slot <id>', 'Dedicated free prewired test slot')
    .requiredOption('--server <id>')
    .option('--prepare-only', 'Pause for issuer checks before resuming')
    .parse(argv, { from: 'user' })
    .opts<Options>()
  console.log((await exercise(opts)).join('\n'))
}
