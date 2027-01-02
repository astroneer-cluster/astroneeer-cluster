import { lstatSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual as equal } from 'node:util'
import { serverId } from './contract.js'
import {
  games,
  lock,
  operator,
  registrations,
  requireSafe as ensure,
  retired,
  router,
  sameVersion,
  type Kube,
} from './delete-kube.js'
import { idle, inspect, noWriters, operationsIdle, receipt, recheck, type Plan } from './delete-plan.js'
import { verifyProfile } from './delete-profile.js'
import { context } from './deploy.js'
import { cleanupMapping, connection, describe, type Gateway } from './gateway.js'
import type { Resource } from './inventory-pool.js'
import { messages } from './messages/index.js'
import { backupPath } from './world.js'
import { check, cluster, digest, kubectl } from './world-pod.js'
import { guard, lifecycle, quoted, withPod, type Pause, type Ports } from './world-server.js'

type Options = { context: string; apply?: boolean; confirm?: string; maintenance?: boolean }
type DeletePorts = Ports & {
  verifyProfile?: typeof verifyProfile
  gateway?: Gateway
  approve?: (plan: string, server: string) => Promise<boolean>
  step?: (stage: string) => void
}
const text = messages.deletion

// RWO and an empty VolumeAttachment list alone cannot fence a partitioned CSI writer.
function storageProblem(volume: Resource) {
  if (volume.spec.persistentVolumeReclaimPolicy !== 'Delete') return text.retained
  const { hostPath, local, nodeAffinity } = volume.spec
  const terms = nodeAffinity?.required?.nodeSelectorTerms
  const pinned =
    terms?.length === 1 &&
    terms[0].matchExpressions?.some(
      (expr: Resource) =>
        expr.key === 'kubernetes.io/hostname' &&
        expr.operator === 'In' &&
        expr.values?.length === 1 &&
        expr.values[0],
    )
  const path = hostPath?.path ?? local?.path
  if (
    !pinned ||
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    path === '/' ||
    volume.metadata.annotations?.['pv.kubernetes.io/provisioned-by'] !== 'rancher.io/local-path'
  )
    return text.storage
  return ''
}

async function archive(
  world: ReturnType<typeof cluster>,
  server: string,
  file: string,
  ports: DeletePorts,
  target: string,
) {
  const life = guard(target, ports.note)
  try {
    const sha256 = await withPod(world.open(server, false, undefined, life), async (pod) => {
      const saved = await pod.archive(file, true)
      ports.step?.(text.verifying)
      await pod.compare()
      return saved.sha256
    })
    // Ctrl+C during helper cleanup must still stop the server's retirement.
    check(life.signal)
    return sha256
  } finally {
    life.end()
  }
}
async function verified(file: string, sha256: string) {
  const stat = lstatSync(file)
  ensure(
    stat.isFile() &&
      stat.nlink === 1 &&
      (!process.getuid || (stat.uid === process.getuid() && !(stat.mode & 0o077))) &&
      (await digest(file)) === sha256,
  )
}

// Remove access before the workload. A terminal registration with a finalizer keeps the ID and
// reservation occupied, including after the provisioner and router restart.
async function withdraw(k: Kube, plan: Plan) {
  const { server, api, config, registry, routes, registration, origin, port } = plan
  if (registration) {
    registration.metadata.finalizers = [retired]
    const updated = await k.replace(registration)
    ensure(equal(updated.metadata.finalizers, [retired]))
    await k.remove(registrations, updated)
  } else {
    plan.install!()
    for (const role of plan.roles) ensure(equal((await k.replace(role)).rules ?? [], role.rules))
    routes.servers = routes.servers.filter((r: Resource) => r.server_id !== server)
    registry.data['registry.json'] = JSON.stringify(routes)
    ensure(equal((await k.replace(registry)).data, registry.data))
    if (plan.acl) await k.remove('configmaps', plan.acl)
    config.servers = config.servers.filter((r: Resource) => r.id !== server)
    ensure(origin && port)
    if (origin.spec.ports.length === 1) await k.remove('services', origin)
    else {
      origin.spec.ports = origin.spec.ports.filter((p: Resource) => p !== port)
      ensure(equal((await k.replace(origin)).spec.ports, origin.spec.ports))
    }
  }
  for (const caller of config.callers) delete caller.permissions[server]
  api.data['config.json'] = JSON.stringify(config)
  ensure(equal((await k.replace(api)).data, api.data))
}

async function removeWorld(k: Kube, plan: Plan, file: string, sha256: string, pause: Pause) {
  const { services, resources, deployments, sts, claim, volume } = plan
  await k.drained(deployments)
  await noWriters(k, claim)
  await verified(file, sha256)
  await k.remove('statefulsets.apps', sts)
  for (const service of services) await k.remove('services', service)
  for (const { type, obj } of resources) {
    if (
      type === 'configmaps' &&
      obj.metadata.namespace === games &&
      [plan.server + '-config', plan.server + '-checker-ready'].includes(obj.metadata.name)
    )
      await k.remove(type, obj)
  }
  await k.drained(deployments)
  ensure(!(await k.get(games, 'statefulsets.apps', plan.server, true)))
  sameVersion(volume, await k.get('', 'persistentvolumes', volume.metadata.name))
  await verified(file, sha256)
  await noWriters(k, claim)
  await k.remove('persistentvolumeclaims', claim)
  for (let i = 0; i < 120; i++) {
    const live = await k.get('', 'persistentvolumes', volume.metadata.name, true)
    if (!live) return
    ensure(live.metadata.uid === volume.metadata.uid)
    await pause(1000)
  }
  throw Error(text.pending('persistentvolumes/' + volume.metadata.name))
}

async function resume(k: Kube, stopped: Resource[], plan: Plan, completed: boolean) {
  for (const d of [...stopped].reverse()) {
    const live = await k.get(router, 'deployments.apps', d.metadata.name)
    if (!completed && live.metadata.uid === d.metadata.uid && equal(live.spec, d.spec)) continue
    ensure(live.metadata.uid === d.metadata.uid && equal(live.spec, { ...d.spec, replicas: 0 }))
    if (completed && !plan.dynamic && d === plan.deployments[2]) {
      const relay = live.spec.template.spec.containers.find((c: Resource) => c.name === 'relay')
      relay.ports = relay.ports.filter((p: Resource) => p.name !== plan.server)
      if (plan.last) {
        await k.replace(live)
        continue
      }
    }
    live.spec.replicas = d.spec.replicas
    ensure((await k.replace(live)).spec.replicas === d.spec.replicas)
  }
  for (const d of stopped) if (!completed || !plan.last || d !== plan.deployments[2]) await k.available(d)
}

export async function deleteServer(home: string, server: string, options: Options, ports: DeletePorts) {
  const { note, run = kubectl, pause = delay, now = () => new Date(), step, approve } = ports
  serverId(server)
  const target = context(options.context)
  if (options.apply && (!options.maintenance || options.confirm !== server)) throw Error(text.confirm)
  const k = operator(target, run, pause)
  const world = cluster(target, run)
  async function preflight(approvedFile?: string) {
    const plan = await inspect(home, server, k)
    const rule = plan.dynamic ? undefined : connection(home, server, plan.endpoint, plan.sts.metadata.uid)
    const running = await idle(home, k, plan, world, ports, () =>
      (ports.verifyProfile ?? verifyProfile)(home, target, run),
    )
    const file = approvedFile ?? backupPath(home, server + '-before-delete', now())
    const directory = lstatSync(dirname(file), { throwIfNoEntry: false })
    ensure(!directory || directory.isDirectory())
    if (lstatSync(file, { throwIfNoEntry: false })) throw Error(messages.world.exists(file))
    const folder = directory && [directory.dev, directory.ino]
    const problem = storageProblem(plan.volume)
    return { plan, rule, running, file, folder, problem }
  }
  const { plan, rule, running, file, folder, problem } = await preflight()
  const { sts, claim, volume, deployments } = plan
  const mapping = rule && describe(rule)
  const allowed = !problem
  const details = {
    mode: 'delete',
    server,
    context: target,
    source: plan.dynamic ? 'api' : 'installer',
    running,
    claim: claim.metadata.name,
    claimUid: claim.metadata.uid,
    volume: volume.metadata.name,
    volumeUid: volume.metadata.uid,
    reclaimPolicy: volume.spec.persistentVolumeReclaimPolicy,
    storageClass: volume.spec.storageClassName,
    workloadUid: sts.metadata.uid,
    endpoint: plan.endpoint,
    mapping,
    registrationUid: plan.registration?.metadata.uid,
    slot: plan.slotId,
    maintenance: true,
    relayStaysStopped: plan.last,
    file,
  }
  const summary = [
    target + ' / ' + server + ' (' + details.source + ') ' + plan.endpoint,
    'PVC ' +
      details.claim +
      ' (' +
      details.claimUid +
      ') → PV ' +
      details.volume +
      ' (' +
      details.volumeUid +
      ', ' +
      details.reclaimPolicy +
      ')',
    text.file + ' ' + file,
    ...(plan.dynamic ? [text.reserved] : []),
    ...(plan.last ? [text.last] : []),
    ...(mapping ? [mapping.rule, mapping.action] : []),
  ]
  if (!options.apply) {
    const data = { ...details, applied: false, allowed, problem, impact: text.impact }
    const preview = [text.plan, ...summary, text.impact].join('\n')
    if (!allowed || !approve || options.maintenance || options.confirm !== undefined)
      return { data, text: preview + '\n' + (problem || text.previewId(server)) }
    if (!(await approve(preview, server))) return { data, text: text.cancelled }
    step?.(text.rechecking)
    // Keep the approved plan and its conditional writes. Never silently retarget after a prompt.
    const next = await preflight(file)
    ensure(
      !next.problem &&
        running === next.running &&
        plan.last === next.plan.last &&
        equal(folder, next.folder) &&
        equal(rule, next.rule) &&
        equal(receipt(plan), receipt(next.plan)),
    )
    deployments.forEach((d, i) => sameVersion(d, next.plan.deployments[i]))
  } else {
    if (!allowed) throw Error(problem)
    note(text.impact)
  }
  if (running) {
    const life = guard(target, note)
    try {
      note(messages.world.stopping(server))
      await lifecycle(world, ports.api, server, options, life, pause).stop()
      check(life.signal)
    } finally {
      life.end()
    }
    await recheck(k, plan, true)
  }
  ensure((await world.target(server)).state === 'stopped')
  const stopped: Resource[] = []
  const fence = await k.record(lock, receipt(plan))
  let retiring = false,
    completed = false,
    sha256 = ''
  try {
    try {
      step?.(text.draining)
      for (const d of deployments) {
        const adjusted = structuredClone(d)
        adjusted.spec.replicas = 0
        stopped.push(d)
        ensure((await k.replace(adjusted)).spec.replicas === 0)
      }
      await k.drained(deployments, true)
      if (plan.acl) await pause(15_000) // Outlive any policy lease issued before draining the singleton.
      await operationsIdle(k, plan)
      await recheck(k, plan)
      await noWriters(k, claim)
      note(messages.world.copying)
      sha256 = await archive(world, server, file, ports, target)
      await verified(file, sha256)
      note(messages.world.kept(file))
      await recheck(k, plan)
      await k.drained(deployments)
      await noWriters(k, claim)
      sameVersion(fence, await k.get(router, 'configmaps', lock))
      step?.(text.withdrawing)
      retiring = true
      await k.record(plan.journal, { ...receipt(plan), sha256 })
      await withdraw(k, plan)
      step?.(text.removing)
      await removeWorld(k, plan, file, sha256, pause)
      completed = true
    } finally {
      if (!retiring || completed) {
        if (completed) step?.(text.resuming)
        await resume(k, stopped, plan, completed)
        await k.remove('configmaps', fence)
      }
    }
  } catch (error) {
    throw Error(
      [
        error instanceof Error ? error.message : '',
        text.failure,
        'astroctl cluster status --context ' + quoted(target),
      ].join(' '),
    )
  }
  const gateway = rule && (await cleanupMapping(home, rule, ports.gateway ?? { confirm: async () => false }))
  return {
    data: { ...details, applied: true, sha256, storage: 'deleted', gateway },
    text: [text.done, ...summary, 'SHA-256 ' + sha256, ...(gateway ? [gateway.message] : [])].join('\n'),
  }
}
