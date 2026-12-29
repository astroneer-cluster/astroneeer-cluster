import { expect, it } from 'vitest'
import { messages } from '../src/messages/index.js'
import {
  bootstrapReport,
  deployReport,
  installReport,
  issueReport,
  playitReport,
  reservationsReport,
  storageReport,
  upgradeReport,
} from '../src/operator-report.js'

const labels = messages.operator
const context = 'lab'

it('shows installation and Playit outcomes without exposing credentials', () => {
  expect(installReport({ path: '/tmp/cluster', created: false })).toContain(labels.preserved)
  expect(installReport({ path: '/tmp/cluster', created: true })).toContain('/tmp/cluster')
  expect(playitReport({ context, configured: false, created: false })).toContain(labels.missing)
  expect(playitReport({ context, configured: true, created: false })).toContain(labels.configured)
  expect(playitReport({ context, configured: true, created: true })).toContain(labels.created)
})

it('distinguishes planned resources from applied changes and lists each server', () => {
  const plan = { context, overlay: 'site', applied: false, resources: ['Service/game', 'Deployment/relay'] }
  const preview = deployReport(plan)
  expect(preview).toContain(labels.preview)
  expect(preview).toContain(plan.resources.join('\n'))
  expect(deployReport({ ...plan, applied: true })).toContain(labels.applied)
  const servers = [
    { name: 'red', action: 'planned' },
    { name: 'blue', action: 'preserved' },
  ]
  const report = bootstrapReport({ context, servers })
  expect(report).toContain('red')
  expect(report).toContain(labels.planned)
  expect(report).toContain('blue')
  expect(report).toContain(labels.preserved)
})

it('shows the old and new images, effective requests and startup changes without control codes', () => {
  const report = upgradeReport({
    context,
    server: 'red',
    previous: 'old',
    image: 'new',
    applied: true,
    requests: { cpu: '500m', memory: '1Gi' },
    args: ['launch\nserve'],
    restart: messages.performance.restart,
  })
  for (const part of ['old', 'new', '500m', '1Gi', 'launch', 'serve', messages.performance.restart])
    expect(report).toContain(part)
  expect(installReport({ path: '/tmp/\x1b[2J', created: true })).not.toContain('\x1b')
})

it('retains the human-readable provisioning results and handles an empty certificate queue', () => {
  const result = 'astro-servers/slot create\n' + messages.provisioning.checked
  expect(reservationsReport({ applied: false, result })).toContain(result)
  expect(issueReport({ result })).toBe(result)
  expect(issueReport({ result: '' })).toBe(labels.noCertificates)
})

it('distinguishes a source claim, snapshot and new claim and preserves the next step', () => {
  const data = {
    context,
    mode: 'restore' as const,
    namespace: 'astro-servers',
    server: 'red',
    sourceClaim: 'saved-red-0',
    sourceUid: 'uid-source',
    snapshot: 'point',
    snapshotUid: 'uid-point',
    snapshotClass: undefined,
    storageClass: 'csi',
    target: 'copy',
    kind: 'PersistentVolumeClaim',
    applied: true,
    createdUid: 'uid-copy',
    next: messages.storage.restoreNext,
  }
  const report = storageReport(data)
  for (const part of [
    'saved-red-0',
    'uid-source',
    'point',
    'uid-point',
    'copy',
    'uid-copy',
    'csi',
    data.next,
  ])
    expect(report).toContain(part)
  const backup = storageReport({
    ...data,
    mode: 'backup',
    kind: 'VolumeSnapshot',
    target: data.snapshot,
    snapshotClass: 'class',
    snapshotUid: undefined,
    applied: false,
    createdUid: undefined,
    next: messages.storage.preview,
  })
  expect(backup).toContain('class')
  expect(backup).toContain(messages.storage.preview)
  expect(backup).not.toContain('undefined')
})
