import type { bootstrap, deploy, install, playit, upgrade } from './deploy.js'
import type { issue, reservations } from './provisioning.js'
import type { storage } from './storage.js'
import { messages } from './messages/index.js'

const labels = messages.operator
const outcome = (applied: boolean) => (applied ? labels.applied : labels.preview)
const clean = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')

export function installReport(data: ReturnType<typeof install>) {
  return (data.created ? labels.created : labels.preserved) + '  ' + clean(data.path)
}

export function deployReport(data: ReturnType<typeof deploy>) {
  return [
    outcome(data.applied) + ' · ' + clean(data.context) + ' / ' + data.overlay,
    ...data.resources.map(clean),
  ].join('\n')
}

export function upgradeReport(data: ReturnType<typeof upgrade>) {
  const lines = [
    outcome(data.applied) + ' · ' + clean(data.context) + ' / ' + data.server,
    labels.source + '  ' + clean(data.previous),
    labels.target + '  ' + data.image,
  ]
  if (data.requests) {
    lines.push(labels.resources)
    for (const [name, value] of Object.entries(data.requests))
      lines.push('  ' + clean(name) + '  ' + clean(String(value)))
  }
  if (data.args) {
    lines.push(labels.startup)
    for (const arg of data.args) for (const line of arg.trimEnd().split('\n')) lines.push('  ' + clean(line))
  }
  return [...lines, data.restart].join('\n')
}

export function bootstrapReport(data: ReturnType<typeof bootstrap>) {
  const actions = { planned: labels.planned, preserved: labels.preserved, created: labels.created }
  const lines = data.servers.map(
    ({ name, action }: { name: string; action: keyof typeof actions }) =>
      clean(name) + '  ' + actions[action],
  )
  return [clean(data.context), ...lines].join('\n')
}

export function reservationsReport(data: ReturnType<typeof reservations>) {
  return outcome(data.applied) + '\n' + data.result
}

export function issueReport(data: Awaited<ReturnType<typeof issue>>) {
  return data.result || labels.noCertificates
}

export function playitReport(data: ReturnType<typeof playit>) {
  const state = data.created ? labels.created : data.configured ? labels.configured : labels.missing
  return clean(data.context) + ' · Playit  ' + state
}

function resource(name: string, uid?: string) {
  return name + (uid ? ' (' + clean(uid) + ')' : '')
}

export function storageReport(data: Awaited<ReturnType<typeof storage>>) {
  const lines = [
    outcome(data.applied) + ' · ' + clean(data.context) + ' / ' + data.namespace + ' / ' + data.server,
    labels.source + '  PVC ' + resource(data.sourceClaim, data.sourceUid),
    'StorageClass  ' + clean(data.storageClass),
  ]
  if (data.snapshotClass) lines.push('VolumeSnapshotClass  ' + data.snapshotClass)
  if (data.mode === 'restore') lines.push('VolumeSnapshot  ' + resource(data.snapshot, data.snapshotUid))
  lines.push(labels.target + '  ' + data.kind + ' ' + resource(data.target, data.createdUid), data.next)
  return lines.join('\n')
}
