import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { exercise } from '../src/exercises/verify-provisioning-access.js'
import { API, CONTROL, admit } from '../src/admission-policy.js'
const root = 'deploy/k3s/overlays/single-node-playit-provisioning/'
const options = {
  context: 'fake',
  clusterUid: 'fixture',
  server: 'admission-one',
  slot: 'slot-04',
  template: root + 'template.json',
}
it('stops at a mismatched disposable cluster identity', async () => {
  let calls = 0
  await expect(
    exercise(options, async (args) => {
      expect(args).toContain('kube-system')
      calls++
      return { metadata: { uid: 'other' } }
    }),
  ).rejects.toThrow()
  expect(calls).toBe(1)
})
it('exercises prepare, restart, requested denials, dry-run scale and terminal failure on a disposable fixture', async () => {
  const template = JSON.parse(readFileSync(options.template, 'utf8'))
  const origins = JSON.parse(readFileSync(root + 'origins.json', 'utf8'))
  let cm = {
    kind: 'ConfigMap',
    metadata: { resourceVersion: '1' },
    data: { 'reservations.json': readFileSync('scripts/k3s/fixtures/reservations-v2.json', 'utf8') },
  }
  let registration: any, workload: any
  const outcomes: boolean[] = []
  const resources: any[] = []
  async function run(args: string[], actor?: string, obj?: any, deny?: boolean) {
    const [verb, kind] = args
    if (kind === 'namespace') return { metadata: { uid: 'fixture' } }
    if (kind === 'cm') return structuredClone(cm)
    if (kind === 'astroneerserver') {
      if (verb === 'get') return structuredClone(registration)
      const [uid, version, status] = JSON.parse(args[args.indexOf('-p') + 1])
      expect(uid.value).toBe(registration.metadata.uid)
      expect(version.value).toBe(registration.metadata.resourceVersion)
      registration.status = status.value
      registration.metadata.resourceVersion += '1'
      return structuredClone(registration)
    }
    if (verb === 'get') return undefined
    if (obj?.kind === 'AstroneerServer') {
      registration = { ...obj, metadata: { ...obj.metadata, uid: 'fresh', resourceVersion: '10' } }
      return structuredClone(registration)
    }
    const request: any = {
      namespace: 'astro-servers',
      operation: verb === 'create' ? 'CREATE' : 'UPDATE',
      object: obj,
      userInfo: { username: actor },
    }
    if (verb === 'replace') Object.assign(request, { name: 'astro-route-reservations', oldObject: cm })
    if (verb === 'patch') {
      expect(args).toContain('--dry-run=server')
      expect(actor).toBe(CONTROL)
      Object.assign(request, {
        subResource: 'scale',
        name: options.server,
        oldObject: workload,
        object: { kind: 'Scale', ...JSON.parse(args[args.indexOf('-p') + 1]) },
      })
      outcomes.push(!deny)
    } else expect(actor).toBe(API)
    const verdict = admit(request, template, origins, async (p) =>
      p.includes('configmaps') ? cm : p.includes('statefulsets') ? workload : registration,
    )
    if (deny) {
      expect(args).toContain('--dry-run=server')
      await expect(verdict).rejects.toThrow()
      return
    }
    await verdict
    if (verb === 'replace') cm = obj
    if (verb === 'create') {
      resources.push(obj.metadata.name)
      if (obj.kind === 'StatefulSet') {
        obj.metadata.uid = 'created'
        workload = obj
      }
    }
    return obj
  }
  await exercise({ ...options, prepareOnly: true }, run)
  expect(resources).toHaveLength(0)
  expect(registration.status.stage).toBe('prepare_resources')
  await exercise(options, run)
  expect(resources).toHaveLength(5)
  expect(outcomes).toEqual([true, true, false])
  expect(registration.status).toMatchObject({ state: 'failed', errorCode: 'route_rejected' })
})
