import { execFile } from 'node:child_process'
import { z } from 'zod'
import { serverId } from './contract.js'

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

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function name(value: string | undefined, label: string) {
  ensure(
    value &&
      value.length <= 253 &&
      value.split('.').every((part) => part.length <= 63 && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(part)),
    `${label} 이름을 올바르게 지정하세요.`,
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
      ensure(value, '잘못된 응답')
      return value
    } catch {
      throw Error(`${target} 조회 실패. 컨텍스트, RBAC, CSI 스냅샷 API를 확인하세요.`)
    }
  }
  async function get(kind: string, key: string, scoped: boolean) {
    const value = await read(resourceNames[kind] + '/' + name(key, kind), scoped)
    const obj = checked(identity, value, `${kind} 식별 정보가 없거나 삭제 중입니다.`)
    ensure(
      obj.kind === kind && obj.metadata.name === key && obj.metadata.namespace === (scoped ? ns : undefined),
      `${kind} 대상 불일치`,
    )
    return value
  }
  async function absent(kind: string, key: string) {
    ensure(
      (await read(resourceNames[kind] + '/' + key, true, true)) === null,
      `${kind}/${key}이 이미 있습니다. 다른 이름을 사용하세요.`,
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
        '대상 불일치',
      )
      return result.metadata.uid
    } catch {
      throw Error(`${target} 생성 결과를 확인할 수 없습니다. 재시도 전에 해당 리소스를 조회하세요.`)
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
  const workload = checked(
    stopped,
    await client.get('StatefulSet', server, true),
    '게임을 완전히 중지하고 StatefulSet의 saved PVC 보존 정책(Retain)을 확인하세요.',
  )
  const { spec, status } = workload
  const selector = spec.selector.matchLabels
  ensure(
    status.observedGeneration === workload.metadata.generation &&
      selector['app.kubernetes.io/name'] === 'astroneer-game' &&
      selector['app.kubernetes.io/instance'] === server &&
      spec.template.spec.containers.some(
        (c) => c.name === 'game' && c.volumeMounts?.some((m) => m.name === 'saved' && m.subPath === 'world'),
      ),
    '게임 서버의 식별 정보 또는 중지 상태를 확인할 수 없습니다.',
  )
  const pvc = checked(
    sourceClaim,
    await client.get('PersistentVolumeClaim', claimName, true),
    '원본 PVC의 바인딩과 접근 모드를 확인하세요.',
  )
  for (const item of [pvc.metadata.labels, spec.template.metadata.labels]) {
    ensure(
      Object.entries(selector).every(([k, v]) => item[k] === v) &&
        selector[registration] === item[registration],
      '게임과 PVC의 소유권이 일치하지 않습니다.',
    )
  }
  const pv = checked(
    volume,
    await client.get('PersistentVolume', pvc.spec.volumeName, false),
    'CSI 스냅샷을 지원하는 PV가 필요합니다. 기본 local-path 저장소로는 사용할 수 없습니다.',
  )
  ensure(
    pv.spec.claimRef.uid === pvc.metadata.uid &&
      pv.spec.claimRef.name === claimName &&
      pv.spec.storageClassName === pvc.spec.storageClassName &&
      spec.volumeClaimTemplates[0].spec.storageClassName === pvc.spec.storageClassName,
    '원본 PVC와 PV의 소유권 또는 StorageClass가 다릅니다.',
  )
  const pods = checked(podList, await client.pods(), 'Pod 마운트를 확인할 수 없습니다.')
  ensure(
    !pods.items.some((pod) =>
      pod.spec.volumes?.some((v) => {
        const mounted = v.persistentVolumeClaim?.claimName
        return mounted && (mounted === claimName || mounted === destination)
      }),
    ),
    'Pod가 원본 또는 복구 대상 PVC를 참조하고 있습니다.',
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
  const point = checked(
    snapshot,
    await client.get('VolumeSnapshot', key, true),
    '사용 가능한 스냅샷과 복구 용량을 확인하세요.',
  )
  const bound = checked(
    content,
    await client.get('VolumeSnapshotContent', point.status.boundVolumeSnapshotContentName, false),
    '스냅샷 바인딩을 확인할 수 없습니다.',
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
    '원본 PVC와 스냅샷의 식별 정보가 일치하지 않습니다.',
  )
  return { uid: point.metadata.uid, size: point.status.restoreSize, contentUid: bound.metadata.uid }
}

export async function storage(mode: 'backup' | 'restore', server: string, opts: Options, run: Run = kubectl) {
  serverId(server)
  ensure(opts.context?.trim() && !/^-|[\x00-\x1f\x7f]/.test(opts.context), '--context 이름이 필요합니다.')
  const key = name(opts.snapshot, '--snapshot')
  const isBackup = mode === 'backup'
  const target = isBackup ? key : name(opts.claim, '--claim')
  ensure(isBackup || !target.startsWith('saved-'), 'saved- 이름은 게임의 원본 PVC용입니다.')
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
        'VolumeSnapshotClass를 확인하세요.',
      )
      ensure(snapshotClass.driver === src.driver, 'PV와 스냅샷 클래스의 CSI 드라이버가 다릅니다.')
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
  if (opts.apply)
    ensure(
      JSON.stringify(plan) === JSON.stringify(await prepare()),
      '점검 중 리소스 식별 정보가 바뀌었습니다.',
    )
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
      ? '미리보기입니다. 생성하려면 --apply를 지정하세요.'
      : isBackup
        ? 'VolumeSnapshot의 readyToUse를 확인하세요. 별도 외부 백업이 필요합니다.'
        : '복구 PVC의 바인딩과 월드 내용을 확인하세요. 게임 연결은 변경하지 않았습니다.',
  }
}
