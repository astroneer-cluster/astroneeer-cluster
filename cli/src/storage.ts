import { execFile } from 'node:child_process'
import { z } from 'zod'
import { serverId } from './contract.js'
import { messages } from './messages/index.js'

type Options = {
  context: string
  snapshot: string
  snapshotClass?: string
  claim?: string
  apply?: boolean
}
type Run = (args: string[], input?: string) => Promise<string>
const ns = 'astro-servers'
const group = 'snapshot.storage.k8s.io'
const snapshots = 'volumesnapshots.' + group
const registration = 'games.astroneer-cluster.github.io/registration-uid'
const sourceKey = 'astroctl.mirolab.dev/source-pvc-uid'
const kubectl: Run = (args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      'kubectl',
      args,
      {
        encoding: 'utf8',
        shell: false,
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
    child.stdin?.on('error', reject)
    child.stdin?.end(input)
  })

function ensure(condition: unknown, message = ''): asserts condition {
  if (!condition) throw new Error(message)
}

function name(value: string | undefined, label: string) {
  ensure(
    value &&
      value.length <= 253 &&
      value.split('.').every((part) => part.length <= 63 && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(part)),
    messages.storage.name(label),
  )
  return value
}

function checked<T>(type: z.ZodType<T>, input: unknown, reason: string): T {
  const parsed = type.safeParse(input)
  ensure(parsed.success, reason)
  return parsed.data
}

const uid = z.string().min(1)
const labels = z.record(z.string(), z.string())
const metadata = z.object({
  name: z.string(),
  namespace: z.string().optional(),
  uid,
  deletionTimestamp: z.null().optional(),
  labels: labels.optional(),
  annotations: labels.optional(),
})
const ref = z.object({ name: z.string(), namespace: z.literal(ns), uid })
const identity = z.object({ kind: z.string(), metadata })
const resourceNames: Record<string, string> = {
  StatefulSet: 'statefulsets.apps',
  PersistentVolumeClaim: 'persistentvolumeclaims',
  PersistentVolume: 'persistentvolumes',
  VolumeSnapshotClass: 'volumesnapshotclasses.' + group,
  VolumeSnapshot: snapshots,
  VolumeSnapshotContent: 'volumesnapshotcontents.' + group,
}

function client(context: string, run: Run) {
  const base = ['--context', context, '--request-timeout=10s']
  const local = ['--namespace', ns]
  async function read(target: string, scoped: boolean, missing = false) {
    try {
      const result = await run([
        ...base,
        ...(scoped ? local : []),
        'get',
        target,
        '-o',
        'json',
        ...(missing ? ['--ignore-not-found'] : []),
      ])
      if (missing && !result.trim()) return null
      const value: unknown = JSON.parse(result)
      ensure(value)
      return value
    } catch {
      throw Error(messages.storage.read(target))
    }
  }
  async function get(kind: string, key: string, scoped: boolean) {
    const value = await read(resourceNames[kind] + '/' + name(key, kind), scoped)
    const obj = checked(identity, value, messages.storage.identity(kind))
    ensure(
      obj.kind === kind && obj.metadata.name === key && obj.metadata.namespace === (scoped ? ns : undefined),
      messages.storage.mismatch(kind),
    )
    return value
  }
  async function absent(kind: string, key: string) {
    ensure(
      (await read(resourceNames[kind] + '/' + key, true, true)) === null,
      messages.storage.exists(kind + '/' + key),
    )
  }
  async function create(document: { kind: string; metadata: { name: string } }) {
    const target = document.kind + '/' + document.metadata.name
    try {
      const raw = await run([...base, ...local, 'create', '-f', '-', '-o', 'json'], JSON.stringify(document))
      const result = identity.parse(JSON.parse(raw))
      ensure(
        result.kind === document.kind &&
          result.metadata.namespace === ns &&
          result.metadata.name === document.metadata.name,
      )
      return result.metadata.uid
    } catch {
      throw Error(messages.storage.unconfirmed(target))
    }
  }
  return { get, absent, create, pods: () => read('pods', true) }
}
type Client = ReturnType<typeof client>

const stopped = z.object({
  metadata: metadata.extend({ generation: z.int().positive() }),
  spec: z.object({
    replicas: z.literal(0),
    selector: z.object({ matchLabels: labels }),
    template: z.object({
      metadata: z.object({ labels }),
      spec: z.object({
        containers: z.array(
          z.object({
            name: z.string(),
            volumeMounts: z.array(z.object({ name: z.string(), subPath: z.string().optional() })).optional(),
          }),
        ),
      }),
    }),
    volumeClaimTemplates: z.tuple([
      z.object({
        metadata: z.object({ name: z.literal('saved') }),
        spec: z.object({ storageClassName: z.string() }),
      }),
    ]),
    persistentVolumeClaimRetentionPolicy: z.object({
      whenDeleted: z.literal('Retain'),
      whenScaled: z.literal('Retain'),
    }),
  }),
  status: z.object({
    observedGeneration: z.int(),
    replicas: z.literal(0),
    readyReplicas: z.literal(0).optional(),
  }),
})
const sourceClaim = z.object({
  metadata: metadata.extend({ labels }),
  spec: z.object({
    storageClassName: z.string().min(1),
    volumeName: z.string().min(1),
    volumeMode: z.literal('Filesystem'),
    accessModes: z.tuple([z.literal('ReadWriteOnce')]),
  }),
  status: z.object({ phase: z.literal('Bound') }),
})
const volume = z.object({
  metadata,
  spec: z.object({
    claimRef: ref,
    storageClassName: z.string(),
    csi: z.object({ driver: uid, volumeHandle: uid }),
  }),
  status: z.object({ phase: z.literal('Bound') }),
})
const podList = z.object({
  items: z.array(
    z.object({
      spec: z.object({
        volumes: z
          .array(z.object({ persistentVolumeClaim: z.object({ claimName: z.string() }).optional() }))
          .optional(),
      }),
    }),
  ),
})

async function source(client: Client, server: string, destination?: string) {
  const claimName = 'saved-' + server + '-0'
  const workload = checked(stopped, await client.get('StatefulSet', server, true), messages.storage.stopped)
  const { spec, status } = workload
  const selector = spec.selector.matchLabels
  ensure(
    status.observedGeneration === workload.metadata.generation &&
      selector['app.kubernetes.io/name'] === 'astroneer-game' &&
      selector['app.kubernetes.io/instance'] === server &&
      spec.template.spec.containers.some(
        (c) => c.name === 'game' && c.volumeMounts?.some((m) => m.name === 'saved' && m.subPath === 'world'),
      ),
    messages.storage.server,
  )
  const pvc = checked(
    sourceClaim,
    await client.get('PersistentVolumeClaim', claimName, true),
    messages.storage.claim,
  )
  for (const item of [pvc.metadata.labels, spec.template.metadata.labels]) {
    ensure(
      Object.entries(selector).every(([k, v]) => item[k] === v) &&
        selector[registration] === item[registration],
      messages.storage.ownership,
    )
  }
  const pv = checked(
    volume,
    await client.get('PersistentVolume', pvc.spec.volumeName, false),
    messages.storage.csi,
  )
  ensure(
    pv.spec.claimRef.uid === pvc.metadata.uid &&
      pv.spec.claimRef.name === claimName &&
      pv.spec.storageClassName === pvc.spec.storageClassName &&
      spec.volumeClaimTemplates[0].spec.storageClassName === pvc.spec.storageClassName,
    messages.storage.volume,
  )
  const pods = checked(podList, await client.pods(), messages.storage.pods)
  ensure(
    !pods.items.some((pod) =>
      pod.spec.volumes?.some((v) => {
        const mounted = v.persistentVolumeClaim?.claimName
        return mounted && (mounted === claimName || mounted === destination)
      }),
    ),
    messages.storage.mounted,
  )
  return {
    claimName,
    pvcUid: pvc.metadata.uid,
    workloadUid: workload.metadata.uid,
    pvUid: pv.metadata.uid,
    storageClass: pvc.spec.storageClassName,
    ...pv.spec.csi,
  }
}

const snapshot = z.object({
  metadata,
  spec: z.object({
    volumeSnapshotClassName: z.string(),
    source: z.object({ persistentVolumeClaimName: z.string() }),
  }),
  status: z.object({
    readyToUse: z.literal(true),
    boundVolumeSnapshotContentName: z.string(),
    error: z.null().optional(),
    restoreSize: z.string().regex(/^[1-9][0-9]*(?:[EPTGMK]i?|k)?$/),
  }),
})
const content = z.object({
  metadata,
  spec: z.object({
    driver: uid,
    volumeSnapshotClassName: z.string(),
    source: z.object({ volumeHandle: uid }),
    volumeSnapshotRef: ref,
  }),
  status: z.object({ readyToUse: z.literal(true), error: z.null().optional() }),
})

async function recovery(client: Client, src: Awaited<ReturnType<typeof source>>, key: string) {
  const point = checked(snapshot, await client.get('VolumeSnapshot', key, true), messages.storage.snapshot)
  const bound = checked(
    content,
    await client.get('VolumeSnapshotContent', point.status.boundVolumeSnapshotContentName, false),
    messages.storage.binding,
  )
  const spec = bound.spec
  ensure(
    point.metadata.annotations?.[sourceKey] === src.pvcUid &&
      point.spec.source.persistentVolumeClaimName === src.claimName &&
      spec.volumeSnapshotRef.uid === point.metadata.uid &&
      spec.volumeSnapshotRef.name === key &&
      spec.volumeSnapshotClassName === point.spec.volumeSnapshotClassName &&
      spec.source.volumeHandle === src.volumeHandle &&
      spec.driver === src.driver,
    messages.storage.source,
  )
  return { uid: point.metadata.uid, size: point.status.restoreSize, contentUid: bound.metadata.uid }
}

export async function storage(mode: 'backup' | 'restore', server: string, opts: Options, run: Run = kubectl) {
  serverId(server)
  ensure(opts.context?.trim() && !/^-|[\x00-\x1f\x7f]/.test(opts.context), messages.storage.context)
  const key = name(opts.snapshot, '--snapshot')
  const isBackup = mode === 'backup'
  const target = isBackup ? key : name(opts.claim, '--claim')
  ensure(isBackup || !target.startsWith('saved-'), messages.storage.saved)
  const kind = isBackup ? 'VolumeSnapshot' : 'PersistentVolumeClaim'
  const cls = isBackup ? name(opts.snapshotClass, '--snapshot-class') : undefined
  const api = client(opts.context, run)
  async function prepare() {
    await api.absent(kind, target)
    const src = await source(api, server, isBackup ? undefined : target)
    if (cls) {
      const snapshotClass = checked(
        z.object({ driver: uid, metadata }),
        await api.get('VolumeSnapshotClass', cls, false),
        messages.storage.snapshotClass,
      )
      ensure(snapshotClass.driver === src.driver, messages.storage.driver)
      return { src, classUid: snapshotClass.metadata.uid }
    }
    return { src, point: await recovery(api, src, key) }
  }
  const plan = await prepare()
  const { src, point } = plan
  const annotations = {
    [sourceKey]: src.pvcUid,
    ...(point ? { 'astroctl.mirolab.dev/snapshot-uid': point.uid } : {}),
  }
  const document = {
    apiVersion: isBackup ? group + '/v1' : 'v1',
    kind,
    metadata: { namespace: ns, name: target, annotations },
    spec: point
      ? {
          storageClassName: src.storageClass,
          accessModes: ['ReadWriteOnce'],
          volumeMode: 'Filesystem',
          resources: { requests: { storage: point.size } },
          dataSource: { apiGroup: group, kind: 'VolumeSnapshot', name: key },
        }
      : { source: { persistentVolumeClaimName: src.claimName }, volumeSnapshotClassName: cls },
  }
  // These reads cannot lock a controller. Keep the maintenance window open until the CSI operation completes.
  if (opts.apply) ensure(JSON.stringify(plan) === JSON.stringify(await prepare()), messages.storage.changed)
  const createdUid = opts.apply ? await api.create(document) : undefined
  return {
    mode,
    server,
    context: opts.context,
    namespace: ns,
    sourceClaim: src.claimName,
    sourceUid: src.pvcUid,
    snapshot: key,
    snapshotUid: point?.uid ?? createdUid,
    snapshotClass: cls,
    storageClass: src.storageClass,
    target,
    kind,
    applied: Boolean(createdUid),
    createdUid,
    next: !createdUid
      ? messages.storage.preview
      : isBackup
        ? messages.storage.backupNext
        : messages.storage.restoreNext,
  }
}
