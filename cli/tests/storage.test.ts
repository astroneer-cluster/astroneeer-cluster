import { describe, expect, it } from 'vitest'
import { storage } from '../src/storage.js'

const ns = 'astro-servers'
const backup = { context: 'lab', snapshot: 'factory-today', snapshotClass: 'daily' }
const restore = { context: 'lab', snapshot: 'factory-today', claim: 'recovery-factory' }
const source = 'saved-factory-0'
const labels = { 'app.kubernetes.io/name': 'astroneer-game', 'app.kubernetes.io/instance': 'factory' }
const sc = 'astro-worlds'
const snap = 'volumesnapshots.snapshot.storage.k8s.io/factory-today'
const metadata = (name: string, uid: string) => ({ name, uid, namespace: ns })
const pvcMeta = metadata(source, 'pvc-uid')

function fixture() {
  const sts = {
    kind: 'StatefulSet',
    metadata: { ...metadata('factory', 'sts-uid'), generation: 2 },
    spec: {
      replicas: 0,
      selector: { matchLabels: labels },
      template: {
        metadata: { labels },
        spec: { containers: [{ name: 'game', volumeMounts: [{ name: 'saved', subPath: 'world' }] }] },
      },
      volumeClaimTemplates: [{ metadata: { name: 'saved' }, spec: { storageClassName: sc } }],
      persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Retain', whenScaled: 'Retain' },
    },
    status: { observedGeneration: 2, replicas: 0 },
  }
  const claim = {
    kind: 'PersistentVolumeClaim',
    metadata: { ...pvcMeta, labels },
    spec: {
      storageClassName: sc,
      volumeName: 'pv-1',
      volumeMode: 'Filesystem',
      accessModes: ['ReadWriteOnce'],
    },
    status: { phase: 'Bound' },
  }
  const pv = {
    kind: 'PersistentVolume',
    metadata: { name: 'pv-1', uid: 'pv-uid' },
    spec: {
      storageClassName: sc,
      claimRef: { ...pvcMeta },
      csi: { driver: 'csi.example', volumeHandle: 'sensitive-handle' },
    },
    status: { phase: 'Bound' },
  }
  const snapshotClass = {
    kind: 'VolumeSnapshotClass',
    metadata: { name: 'daily', uid: 'class-uid' },
    driver: 'csi.example',
  }
  const pods: { items: unknown[] } = { items: [] }
  const resources: Record<string, unknown> = {
    'statefulsets.apps/factory': sts,
    ['persistentvolumeclaims/' + source]: claim,
    'persistentvolumes/pv-1': pv,
    pods,
    'volumesnapshotclasses.snapshot.storage.k8s.io/daily': snapshotClass,
  }
  const created: Record<string, unknown>[] = []
  const reads: string[] = []
  const run = async (args: string[], input?: string) => {
    expect(args).toEqual(expect.arrayContaining(['--context', 'lab']))
    if (args.includes('get')) {
      const target = args[args.indexOf('get') + 1]
      reads.push(target)
      return JSON.stringify(resources[target]) ?? ''
    }
    expect(args).toEqual(expect.arrayContaining(['--namespace', ns, 'create', '-f', '-']))
    const doc = JSON.parse(input!)
    created.push(doc)
    return JSON.stringify({ ...doc, metadata: { ...doc.metadata, uid: 'created-uid' } })
  }
  return { resources, sts, claim, pv, snapshotClass, pods, created, run, reads }
}

async function recoveryFixture() {
  const sourceCluster = fixture()
  await storage('backup', 'factory', { ...backup, apply: true }, sourceCluster.run)
  const cluster = fixture()
  const original = sourceCluster.created[0]
  const metadata = { ...(original.metadata as Record<string, unknown>), uid: 'snap-uid' }
  const point = {
    ...original,
    metadata,
    status: { readyToUse: true, restoreSize: '5Gi', boundVolumeSnapshotContentName: 'content' },
  }
  const content = {
    kind: 'VolumeSnapshotContent',
    metadata: { name: 'content', uid: 'content-uid' },
    spec: {
      driver: 'csi.example',
      volumeSnapshotClassName: 'daily',
      source: { volumeHandle: 'sensitive-handle' },
      volumeSnapshotRef: { name: backup.snapshot, namespace: ns, uid: 'snap-uid' },
    },
    status: { readyToUse: true },
  }
  cluster.resources[snap] = point
  cluster.resources['volumesnapshotcontents.snapshot.storage.k8s.io/content'] = content
  return { ...cluster, content, point }
}

describe('stopped-world recovery', () => {
  it('previews without writing and creates only a source-bound snapshot on explicit apply', async () => {
    const f = fixture()
    const preview = await storage('backup', 'factory', backup, f.run)
    expect(preview).toMatchObject({ applied: false, sourceClaim: source, sourceUid: 'pvc-uid' })
    expect(f.created).toHaveLength(0)
    const applied = await storage('backup', 'factory', { ...backup, apply: true }, f.run)
    expect(f.created).toEqual([
      expect.objectContaining({
        apiVersion: 'snapshot.storage.k8s.io/v1',
        kind: 'VolumeSnapshot',
        metadata: expect.objectContaining({
          namespace: ns,
          name: backup.snapshot,
          annotations: expect.objectContaining({
            'astroctl.mirolab.dev/source-pvc-uid': 'pvc-uid',
          }),
        }),
        spec: { volumeSnapshotClassName: 'daily', source: { persistentVolumeClaimName: source } },
      }),
    ])
    expect(JSON.stringify([preview, applied, f.created])).not.toContain('sensitive-handle')
  })

  it('checks the selected snapshot and creates a new recovery PVC without switching a live resource', async () => {
    const f = await recoveryFixture()
    expect(await storage('restore', 'factory', restore, f.run)).toMatchObject({ applied: false })
    expect(f.created).toHaveLength(0)
    const result = await storage('restore', 'factory', { ...restore, apply: true }, f.run)
    expect(result).toMatchObject({ applied: true, snapshotUid: 'snap-uid' })
    expect(f.created).toEqual([
      expect.objectContaining({
        kind: 'PersistentVolumeClaim',
        metadata: expect.objectContaining({ namespace: ns, name: restore.claim }),
        spec: {
          accessModes: ['ReadWriteOnce'],
          volumeMode: 'Filesystem',
          storageClassName: sc,
          resources: { requests: { storage: '5Gi' } },
          dataSource: {
            apiGroup: 'snapshot.storage.k8s.io',
            kind: 'VolumeSnapshot',
            name: backup.snapshot,
          },
        },
      }),
    ])
    expect(JSON.stringify(result)).not.toContain('sensitive-handle')
  })

  it.each([
    [
      'running',
      (f: ReturnType<typeof fixture>) => {
        f.sts.spec.replicas = 1
      },
    ],
    [
      'scaling',
      (f: ReturnType<typeof fixture>) => {
        f.sts.status.replicas = 1
      },
    ],
    [
      'stale generation',
      (f: ReturnType<typeof fixture>) => {
        f.sts.status.observedGeneration = 1
      },
    ],
    [
      'foreign selector',
      (f: ReturnType<typeof fixture>) => {
        f.sts.spec.selector.matchLabels = { ...labels, 'app.kubernetes.io/instance': 'peer' }
      },
    ],
    [
      'deletion policy',
      (f: ReturnType<typeof fixture>) => {
        f.sts.spec.persistentVolumeClaimRetentionPolicy.whenScaled = 'Delete'
      },
    ],
    [
      'pending claim',
      (f: ReturnType<typeof fixture>) => {
        f.claim.status.phase = 'Pending'
      },
    ],
    [
      'registration mismatch',
      (f: ReturnType<typeof fixture>) => {
        Object.assign(f.claim.metadata, {
          labels: { ...labels, 'games.astroneer-cluster.github.io/registration-uid': 'other' },
        })
      },
    ],
    [
      'PV owner mismatch',
      (f: ReturnType<typeof fixture>) => {
        f.pv.spec.claimRef.uid = 'wrong'
      },
    ],
    [
      'another writer',
      (f: ReturnType<typeof fixture>) => {
        f.pods.items.push({ spec: { volumes: [{ persistentVolumeClaim: { claimName: source } }] } })
      },
    ],
    [
      'malformed pod list',
      (f: ReturnType<typeof fixture>) => {
        f.resources.pods = {}
      },
    ],
    [
      'non-CSI volume',
      (f: ReturnType<typeof fixture>) => {
        f.resources['persistentvolumes/pv-1'] = { ...f.pv, spec: { claimRef: pvcMeta, hostPath: {} } }
      },
    ],
    [
      'incompatible class',
      (f: ReturnType<typeof fixture>) => {
        f.snapshotClass.driver = 'other'
      },
    ],
    [
      'snapshot already exists',
      (f: ReturnType<typeof fixture>) => {
        f.resources[snap] = {}
      },
    ],
  ])('refuses a backup with %s', async (_, change) => {
    const f = fixture()
    change(f)
    await expect(storage('backup', 'factory', { ...backup, apply: true }, f.run)).rejects.toThrow()
    expect(f.created).toHaveLength(0)
  })

  it('requires valid target names and an explicit context before kubectl', async () => {
    const f = fixture()
    for (const opts of [
      { ...backup, context: '' },
      { ...backup, snapshot: '--other' },
      { ...backup, snapshotClass: '' },
    ]) {
      await expect(storage('backup', 'factory', opts, f.run)).rejects.toThrow()
    }
    for (const claim of [undefined, 'saved-second-0', source, '--other']) {
      await expect(storage('restore', 'factory', { ...restore, claim }, f.run)).rejects.toThrow()
    }
    expect(f.reads).toHaveLength(0)
  })

  it.each(['ready', 'binding', 'handle', 'destination', 'mounted', 'reuse', 'race'])(
    'rejects unsafe restore (%s)',
    async (reason) => {
      const f = await recoveryFixture()
      if (reason === 'ready') f.point.status.readyToUse = false
      if (reason === 'binding') f.content.spec.volumeSnapshotRef.uid = 'different'
      if (reason === 'handle') f.content.spec.source.volumeHandle = 'different'
      if (reason === 'destination') f.resources['persistentvolumeclaims/' + restore.claim] = {}
      if (reason === 'mounted')
        f.pods.items.push({ spec: { volumes: [{ persistentVolumeClaim: { claimName: restore.claim } }] } })
      if (reason === 'reuse') {
        f.claim.metadata.uid = 'different'
        f.pv.spec.claimRef.uid = 'different'
      }
      const run = async (args: string[], input?: string) => {
        const result = await f.run(args, input)
        if (reason === 'race' && args.includes(snap)) f.point.metadata.uid = 'replacement'
        return result
      }
      await expect(storage('restore', 'factory', { ...restore, apply: true }, run)).rejects.toThrow()
      expect(f.created).toHaveLength(0)
    },
  )
})
