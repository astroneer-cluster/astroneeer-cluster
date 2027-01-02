import { afterEach, beforeEach, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deleteServer } from '../src/delete.js'
import { revision } from '../src/inventory-pool.js'
import { messages } from '../src/messages/index.js'
import type { Kubectl } from '../src/world-pod.js'

const games = 'astro-servers',
  router = 'astro-router'
const group = 'games.astroneer-cluster.github.io'
const registration = group + '/registration-uid'
const app = 'app.kubernetes.io/name'
const apply = { context: 'test', apply: true, confirm: 'red', maintenance: true }
let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'astroctl-delete-'))
  mkdirSync(join(home, 'setup'))
  writeFileSync(
    join(home, 'setup', 'servers.env'),
    'SERVER_COUNT=2\nSERVER_1_ID=red\nPORT_red=2001\nSERVER_2_ID=blue\nPORT_blue=2002\n',
    { mode: 0o600 },
  )
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

function lab(dynamic = false) {
  const objects = new Map<string, any>()
  const writes: string[] = []
  const mods = {
    corrupt: false,
    afterCopy: () => {},
    players: 0,
    unknown: false,
    pvStuck: false,
    compareFails: false,
    interruptCleanup: false,
    interruptStop: '',
    compatible: true,
    profile: true,
  }
  function add(type: string, name: string, fields: any = {}, namespace = games, labels = {}) {
    const key = namespace + '/' + type + '/' + name
    const obj = {
      apiVersion: type.endsWith('.apps') ? 'apps/v1' : 'v1',
      metadata: { name, namespace, labels, uid: name + '-uid-' + type, resourceVersion: '1' },
      ...fields,
    }
    objects.set(key, obj)
    return obj
  }
  const cm = (ns: string, name: string, key: string, value: any) =>
    add('configmaps', name, { data: { [key]: JSON.stringify(value) } }, ns)
  const labels: any = { [app]: 'astroneer-game', 'app.kubernetes.io/instance': 'red' }
  const state = { server_id: 'red', intent: 'stopped', operations: [] }
  let reg: any
  if (dynamic) {
    const type = 'astroneerservers.' + group
    reg = add(type, 'red', {
      kind: 'AstroneerServer',
      apiVersion: group + '/v1alpha1',
      spec: { serverId: 'red', operationId: 'op' },
      status: {
        state: 'succeeded',
        stage: 'start_server',
        resourcesPrepared: true,
        endpoint: { ipv4: '192.0.2.3', port: 8777 },
      },
    })
    const uid = reg.metadata.uid
    labels[registration] = uid
    const slot = {
      id: 'slot',
      ipv4: '192.0.2.3',
      advertisedIpv4: '192.0.2.3',
      port: 8777,
      listenerPort: 18777,
      gameServicePort: 8777,
      owner: { kind: 'registration', serverId: 'red', uid },
    }
    reg.status.routeRevision = revision(slot)
    cm(games, 'astro-route-reservations', 'reservations.json', { version: 1, slots: [slot] })
    cm(router, 'astro-router-slot-state-slot', 'state.json', {
      binding: {
        route_revision: revision(slot),
        registration_uid: uid,
        api_operation_id: 'op',
        statefulset_uid: 'red-uid-statefulsets.apps',
      },
      pvc_uid: 'saved-red-0-uid-persistentvolumeclaims',
      lifecycle: state,
    })
    add('configmaps', 'red-config', { immutable: true }, games, labels)
    add(
      'configmaps',
      'red-checker-ready',
      { immutable: true, data: { registrationUid: uid, secretName: 'red-checker-health-tls' } },
      games,
      { [registration]: uid },
    )
  } else cm(router, 'astro-router-state-red', 'state.json', state)
  cm(router, 'astro-router-state-blue', 'state.json', { ...state, server_id: 'blue' })
  const containers = [
    { name: 'game', volumeMounts: [{ name: 'saved', subPath: 'world' }] },
    { name: 'checker' },
  ]
  const sts = add(
    'statefulsets.apps',
    'red',
    {
      spec: {
        replicas: 0,
        selector: { matchLabels: labels },
        serviceName: 'red-pods',
        template: { metadata: { labels }, spec: { containers } },
        persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Retain', whenScaled: 'Retain' },
        volumeClaimTemplates: [
          { metadata: { name: 'saved', labels }, spec: { accessModes: ['ReadWriteOnce'] } },
        ],
      },
      status: { replicas: 0 },
    },
    games,
    labels,
  )
  const claim = add(
    'persistentvolumeclaims',
    'saved-red-0',
    {
      spec: { volumeName: 'pv', storageClassName: 'local-path', accessModes: ['ReadWriteOnce'] },
      status: { phase: 'Bound' },
    },
    games,
    labels,
  )
  if (!dynamic) sts.metadata.labels = { [app]: 'astroneer-game' }
  const pv = add(
    'persistentvolumes',
    'pv',
    {
      spec: {
        persistentVolumeReclaimPolicy: 'Delete',
        hostPath: { path: '/storage/pvc-saved-red-0' },
        nodeAffinity: {
          required: {
            nodeSelectorTerms: [
              { matchExpressions: [{ key: 'kubernetes.io/hostname', operator: 'In', values: ['local'] }] },
            ],
          },
        },
        storageClassName: 'local-path',
        claimRef: { name: claim.metadata.name, namespace: games, uid: claim.metadata.uid },
      },
      status: { phase: 'Bound' },
    },
    '',
  )
  pv.metadata.annotations = { 'pv.kubernetes.io/provisioned-by': 'rancher.io/local-path' }
  for (const suffix of ['pods', 'checker', 'game'])
    add(
      'services',
      'red-' + suffix,
      {
        spec: {
          type: 'ClusterIP',
          selector: labels,
          clusterIP: suffix === 'pods' ? 'None' : '10.43.0.3',
          ports: [{ protocol: 'UDP', port: dynamic ? 8777 : 2001, targetPort: 'game' }],
        },
      },
      games,
      labels,
    )
  const routes = (dynamic ? ['blue'] : ['red', 'blue']).map((id) => {
    const port = id === 'red' ? 2001 : 2002
    return {
      server_id: id,
      endpoint: '192.0.2.1:' + port,
      listener_port: port,
      game_service_port: port,
      policy: 'on_demand',
    }
  })
  const registry = cm(router, 'astro-router-registry-hash', 'registry.json', { servers: routes })
  const api = cm(router, 'astro-api-config-hash', 'config.json', {
    servers: routes.map((r) => ({
      id: r.server_id,
      checker_url: 'https://' + r.server_id + '-checker.astro-servers.svc:8444',
    })),
    callers: [{ permissions: { red: 'operate', blue: 'view' } }],
    ...(dynamic ? { provisioning: {} } : {}),
  })
  const services = ['astro-api', 'astro-router-control', 'astro-router-relay'].map((name, i) =>
    add(
      'deployments.apps',
      name,
      {
        spec: {
          replicas: 1,
          selector: { matchLabels: { [app]: name } },
          template: {
            spec: {
              volumes: [
                { name: i ? 'registry' : 'config', configMap: { name: (i ? registry : api).metadata.name } },
              ],
              containers: [
                {
                  name: ['api', 'control', 'relay'][i],
                  ports: routes.map((r) => ({
                    protocol: 'UDP',
                    name: r.server_id,
                    containerPort: r.listener_port,
                  })),
                },
              ],
            },
          },
        },
        status: {},
      },
      router,
    ),
  )
  if (dynamic) {
    const deployment = services[1]
    const image = 'ghcr.io/astroneer-cluster/astro-router@sha256:' + 'a'.repeat(64)
    deployment.spec.template.spec.containers[0].image = image
    const rs = add('replicasets.apps', 'astro-router-control-abc', {}, router)
    rs.metadata.ownerReferences = [
      { kind: 'Deployment', name: deployment.metadata.name, controller: true, uid: deployment.metadata.uid },
    ]
    const control = add(
      'pods',
      'astro-router-control-abc-test',
      {
        spec: { containers: [{ name: 'control', image }] },
        status: { phase: 'Running', containerStatuses: [{ name: 'control', ready: true }] },
      },
      router,
      { [app]: deployment.metadata.name },
    )
    control.metadata.ownerReferences = [
      { kind: 'ReplicaSet', controller: true, name: rs.metadata.name, uid: rs.metadata.uid },
    ]
  }
  const origin = add(
    'services',
    'blue-relay',
    {
      spec: {
        type: 'ClusterIP',
        selector: { [app]: 'astro-router-relay' },
        ports: routes.map((r) => ({
          name: r.server_id === 'blue' ? 'game' : r.server_id,
          protocol: 'UDP',
          port: r.listener_port,
          targetPort: r.server_id,
        })),
      },
    },
    router,
  )
  const role = add('roles.rbac.authorization.k8s.io', 'astro-router-workload-access', {
    rules: ['statefulsets', 'statefulsets/scale', 'pods'].map((resource) => ({
      resources: [resource],
      resourceNames: routes.map((r) => r.server_id + (resource === 'pods' ? '-0' : '')),
    })),
  })
  const stateRole = add(
    'roles.rbac.authorization.k8s.io',
    'astro-router-state',
    {
      rules: [
        { resources: ['configmaps'], resourceNames: routes.map((r) => 'astro-router-state-' + r.server_id) },
      ],
    },
    router,
  )
  const running = () => {
    writeFileSync(
      join(home, 'auth.json'),
      JSON.stringify({ format: 'astroctl/v1', url: 'https://test.example', tokenFile: '/test' }),
      { mode: 0o600 },
    )
    add('ingresses.networking.k8s.io', 'astro-api', { spec: { rules: [{ host: 'test.example' }] } }, router)
    sts.spec.replicas = 1
    sts.status.replicas = 1
    const pod = add(
      'pods',
      'red-0',
      {
        spec: { nodeName: 'local', volumes: [{ persistentVolumeClaim: { claimName: 'saved-red-0' } }] },
        status: { phase: 'Running' },
      },
      games,
      labels,
    )
    pod.metadata.ownerReferences = [{ kind: 'StatefulSet', controller: true, uid: sts.metadata.uid }]
  }
  const run: Kubectl = async (args, call) => {
    expect(args.slice(0, 2)).toEqual(['--context', 'test'])
    const ns = args.includes('--namespace') ? args[args.indexOf('--namespace') + 1] : ''
    const [verb, target, path] = args.slice(
      args.findIndex((a) => ['get', 'replace', 'create', 'delete', 'wait', 'exec'].includes(a)),
    )
    const ok = (obj?: unknown) => ({ code: 0, stdout: obj ? JSON.stringify(obj) : '' })
    const body = call?.input ? JSON.parse(Buffer.concat(call.input).toString()) : null
    if (verb === 'exec' && args.includes('capabilities')) {
      expect(ns).toBe(router)
      expect(args.slice(-5)).toEqual(['-c', 'control', '--', '/usr/local/bin/astro-router', 'capabilities'])
      return { code: 0, stdout: mods.compatible ? 'skip-terminating-registrations/v1\n' : 'older\n' }
    }
    if (verb === 'get') {
      if (target === 'pods' && mods.interruptStop === 'target' && writes.includes('stop red')) {
        mods.interruptStop = ''
        process.emit('SIGINT', 'SIGINT')
      }
      if (!target.includes('/'))
        return ok({
          items: [...objects.entries()]
            .filter(([k]) => k.startsWith(ns + '/' + target + '/'))
            .map(([, v]) => v),
        })
      return ok(objects.get(ns + '/' + target))
    }
    writes.push(verb + ' ' + (body?.metadata?.name ?? path))
    if (verb === 'delete' && target === 'pods' && mods.interruptCleanup) {
      mods.interruptCleanup = false
      process.emit('SIGINT', 'SIGINT')
      return { code: null, stdout: '' }
    }
    if (verb === 'wait' || (verb === 'delete' && target === 'pods')) return ok()
    if (verb === 'exec') {
      if (args.includes('tar')) return { code: mods.compareFails ? 1 : 0, stdout: '' }
      const archive = execFileSync('tar', ['-czf', '-', 'saved-red-0/world'], { cwd: home })
      if (call?.output) {
        writeFileSync(call.output, mods.corrupt ? Buffer.from('bad') : archive, { mode: 0o600 })
        mods.afterCopy()
        return ok()
      }
      return { code: 0, stdout: createHash('sha256').update(archive).digest('hex') + ' ' + archive.length }
    }
    if (verb === 'create') {
      if (body.kind === 'Pod') return ok()
      const { metadata, ...other } = body
      return ok(add('configmaps', metadata.name, other, ns))
    }
    if (verb === 'replace') {
      const obj = [...objects.values()].find((v) => v.metadata.uid === body.metadata.uid)
      expect(body.metadata.resourceVersion).toBe(obj.metadata.resourceVersion)
      Object.assign(obj, body)
      if (obj === services[1] && !obj.spec.replicas)
        objects.delete(router + '/pods/astro-router-control-abc-test')
      if (services.includes(obj))
        obj.status = { availableReplicas: obj.spec.replicas, replicas: obj.spec.replicas }
      obj.metadata.resourceVersion = String(+obj.metadata.resourceVersion + 1)
      return ok(obj)
    }
    if (verb === 'delete' && target === '--raw') {
      const entry = [...objects.entries()].find(([, v]) => v.metadata.uid === body.preconditions.uid)!
      const [key, obj] = entry
      expect(body.preconditions.resourceVersion).toBe(obj.metadata.resourceVersion)
      expect(path).toContain('/namespaces/' + ns + '/')
      expect(path.endsWith('/' + obj.metadata.name)).toBe(true)
      if (obj.metadata.finalizers?.length) obj.metadata.deletionTimestamp = '2026-12-27T12:00:00Z'
      else objects.delete(key)
      if (obj === claim && !mods.pvStuck) objects.delete('/persistentvolumes/pv')
      return ok(obj)
    }
    throw Error(args.join(' '))
  }
  const save = join(home, 'saved-red-0', 'world', 'SaveGames')
  mkdirSync(save, { recursive: true })
  writeFileSync(join(save, 'SAVE_1$2026.12.25-06.10.27.savegame'), 'world')
  const go = (
    options: any = apply,
    interaction: Pick<Parameters<typeof deleteServer>[3], 'approve' | 'step' | 'now'> = {},
  ) =>
    deleteServer(home, 'red', options, {
      ...interaction,
      run,
      verifyProfile: async () => {
        if (!mods.profile) throw Error('wrong profile')
      },
      api: () =>
        ({
          read: async () => {
            if (mods.unknown) throw Error('offline')
            return Array(mods.players)
          },
          submit: async (id: string, action: string) => {
            writes.push(action + ' ' + id)
            expect(action).toBe('stop')
            sts.spec.replicas = 0
            sts.status.replicas = 0
            sts.metadata.resourceVersion = '2'
            objects.delete(games + '/pods/red-0')
            if (mods.interruptStop === 'operation') return { state: 'running', operation_id: 'op' }
            return { state: 'succeeded' }
          },
          operation: async () => {
            if (mods.interruptStop === 'operation') process.emit('SIGINT', 'SIGINT')
            return { state: 'succeeded' }
          },
        }) as any,
      note: () => {},
      pause: async () => {},
    })
  return {
    go,
    manage() {
      const binding = '11111111-1111-4111-8111-111111111111'
      writeFileSync(
        join(home, 'setup/acl.env'),
        'PATH_red=managed\nPORT_red=2001\nBINDING_red=' + binding + '\nNEW_red=no\nEDGE_red=\n',
        { mode: 0o600 },
      )
      Object.assign(routes[0], { ip_acl_path: 'managed', ip_acl_binding_id: binding })
      registry.data['registry.json'] = JSON.stringify({ servers: routes })
      const policy = cm(router, 'astro-router-acl-red', 'acl.json', {
        server_id: 'red',
        listener_port: 2001,
        binding_id: binding,
      })
      const acl = add(
        'roles.rbac.authorization.k8s.io',
        'astro-router-acl',
        {
          rules: [
            { resources: ['configmaps'], resourceNames: ['astro-router-acl-red'], verbs: ['get', 'update'] },
          ],
        },
        router,
      )
      return { acl, policy }
    },
    services,
    writes,
    objects,
    claim,
    pv,
    sts,
    reg,
    registry,
    origin,
    api,
    mods,
    running,
    role,
    stateRole,
  }
}

it('previews without writes and requires the ID and a maintenance window', async () => {
  const x = lab()
  x.objects.set(router + '/services/http', {
    metadata: { name: 'http' },
    spec: { ports: [{ targetPort: 'red', protocol: 'TCP' }] },
  })
  const preview = await x.go({ context: 'test' })
  expect(preview.data).toMatchObject({ server: 'red', applied: false })
  expect(preview.text).toContain('--apply --maintenance --confirm red')
  await expect(x.go({ ...apply, confirm: 'blue' })).rejects.toThrow()
  await expect(x.go({ ...apply, maintenance: false })).rejects.toThrow()
  expect(x.writes).toEqual([])
})
it('presents the impact and exact backup path before approval and cancels without stopping', async () => {
  const x = lab()
  x.running()
  let shown = ''
  const result = await x.go(
    { context: 'test' },
    {
      approve: async (plan, id) => {
        expect(id).toBe('red')
        shown = plan
        return false
      },
    },
  )
  expect(shown).toContain(messages.deletion.impact)
  expect(shown).toContain(result.data.file)
  expect(shown).toContain(x.claim.metadata.uid)
  expect(shown).not.toContain('--apply')
  expect(result.data.applied).toBe(false)
  expect(result.text).toBe(messages.deletion.cancelled)
  expect(x.writes).toEqual([])
})
it('does not offer interactive approval for unsafe storage or partial execution flags', async () => {
  const x = lab()
  const interaction = {
    approve: async () => {
      throw Error('unexpected approval')
    },
  }
  for (const flags of [{ confirm: 'red' }, { maintenance: true }]) {
    const preview = await x.go({ context: 'test', ...flags }, interaction)
    expect(preview.data.applied).toBe(false)
  }
  x.pv.spec.persistentVolumeReclaimPolicy = 'Retain'
  const result = await x.go({ context: 'test' }, interaction)
  expect(result.data).toMatchObject({ applied: false, allowed: false })
  expect(result.text).toContain(messages.deletion.retained)
  expect(x.writes).toEqual([])
})
it.each(['workload', 'volume', 'relay', 'deployment', 'players', 'route', 'backup', 'gateway'])(
  'aborts before any mutation if %s changes during approval',
  async (change) => {
    const x = lab()
    x.running()
    const { data } = await x.go({ context: 'test' }, { now: () => new Date(0) })
    const interaction = {
      now: () => new Date(0),
      approve: async () => {
        if (change === 'workload') x.sts.metadata.uid = 'replacement'
        if (change === 'volume') x.pv.metadata.uid = 'replacement'
        if (change === 'relay') x.services[2].spec.replicas++
        if (change === 'deployment') x.services[0].metadata.resourceVersion = '2'
        if (change === 'players') x.mods.players = 1
        if (change === 'route') x.origin.metadata.uid = 'replacement'
        if (change === 'gateway')
          writeFileSync(join(home, 'setup/network.env'), 'CONNECTION_red=router\nLAN_red=192.168.0.7\n', {
            mode: 0o600,
          })
        if (change === 'backup') {
          mkdirSync(join(home, 'backup'))
          writeFileSync(data.file, 'occupied')
        }
        return true
      },
    }
    await expect(x.go({ context: 'test' }, interaction)).rejects.toThrow()
    expect(x.writes).toEqual([])
  },
)
it('shows comparison failures at verification and never announces destructive steps', async () => {
  const x = lab()
  x.mods.compareFails = true
  const stages: string[] = []
  await expect(x.go(apply, { step: (stage) => stages.push(stage) })).rejects.toThrow()
  expect(stages).toEqual([messages.deletion.draining, messages.deletion.verifying])
  expect(x.services.map((s) => s.spec.replicas)).toEqual([1, 1, 1])
})
it.each([true, false])(
  'uses the approved archive path and reports deletion stages (dynamic=%s)',
  async (dynamic) => {
    const x = lab(dynamic)
    let shown = ''
    let time = 0
    const stages: string[] = []
    const { data } = await x.go(
      { context: 'test' },
      {
        now: () => new Date(time),
        approve: async (plan) => {
          shown = plan
          expect(x.writes).toEqual([])
          time += 60_000
          return true
        },
        step: (stage) => stages.push(stage),
      },
    )
    expect(data.applied).toBe(true)
    expect(shown).toContain(data.file)
    expect(readFileSync(data.file).length).toBeGreaterThan(0)
    const text = messages.deletion
    expect(stages).toEqual([
      text.rechecking,
      text.draining,
      text.verifying,
      text.withdrawing,
      text.removing,
      text.resuming,
    ])
  },
)
it('retires only the verified binding without widening access to all ConfigMaps', async () => {
  const x = lab()
  const { acl, policy } = x.manage()
  const original = policy.data['acl.json']
  policy.immutable = true
  await expect(x.go()).rejects.toThrow()
  policy.immutable = false
  policy.data['acl.json'] = original.replace('11111111-', 'modified-')
  const registered = x.registry.data['registry.json']
  x.registry.data['registry.json'] = registered.replace('11111111-', 'modified-')
  await expect(x.go()).rejects.toThrow()
  x.registry.data['registry.json'] = registered.replace('11111111-', '22222222-')
  policy.data['acl.json'] = original.replace('11111111-', '22222222-')
  await expect(x.go()).rejects.toThrow()
  x.registry.data['registry.json'] = registered
  policy.data['acl.json'] = original.replace('11111111-', '22222222-')
  await expect(x.go()).rejects.toThrow()
  expect(x.writes).toEqual([])
  policy.data['acl.json'] = original
  await x.go()
  expect(acl.rules ?? []).toEqual([])
  expect(x.objects.has(router + '/configmaps/astro-router-acl-red')).toBe(false)
})
it('previews a saved router rule and retains manual ownership through deletion', async () => {
  const x = lab()
  writeFileSync(
    join(home, 'setup/network.env'),
    'CONNECTION_red=router\nADDRESS_red=192.0.2.1\nLAN_red=192.168.0.7\n',
    { mode: 0o600 },
  )
  const preview = await x.go({ context: 'test' })
  expect(preview.text).toContain('UDP 2001 → 192.168.0.7:2001')
  expect(x.writes).toEqual([])
  expect((await x.go()).data).toMatchObject({ gateway: { status: 'retained' } })
})
it('refuses retained storage before stopping any workload', async () => {
  const x = lab()
  x.pv.spec.persistentVolumeReclaimPolicy = 'Retain'
  expect((await x.go({ context: 'test' })).data).toMatchObject({ allowed: false, reclaimPolicy: 'Retain' })
  await expect(x.go()).rejects.toThrow()
  expect(x.writes).toEqual([])
})
it('refuses replicated storage without a previous-writer exclusion authority', async () => {
  const x = lab()
  delete x.pv.spec.hostPath
  x.pv.spec.csi = { driver: 'replicated', volumeHandle: 'v1' }
  expect((await x.go({ context: 'test' })).data).toMatchObject({ allowed: false })
  await expect(x.go()).rejects.toThrow()
  expect(x.writes).toEqual([])
})
it('backs up first and preserves the other port, grants and worlds', async () => {
  const x = lab()
  const { data } = await x.go()
  expect(data).toMatchObject({ applied: true, volume: 'pv', storage: 'deleted' })
  expect(readFileSync(data.file).length).toBeGreaterThan(0)
  expect(x.origin.spec.ports.map((p: any) => p.targetPort)).toEqual(['blue'])
  expect(x.role.rules.map((r: any) => r.resourceNames)).toEqual([['blue'], ['blue'], ['blue-0']])
  expect(x.stateRole.rules[0].resourceNames).toEqual(['astro-router-state-blue'])
  expect(JSON.parse(x.api.data['config.json']).callers[0].permissions).toEqual({ blue: 'view' })
  expect(JSON.parse(x.registry.data['registry.json']).servers.map((s: any) => s.server_id)).toEqual(['blue'])
  expect(x.services.map((s) => s.spec.replicas)).toEqual([1, 1, 1])
  expect(x.objects.has(games + '/persistentvolumeclaims/saved-red-0')).toBe(false)
})
it('keeps a terminating registration and occupied slot while removing only the owned workload', async () => {
  const x = lab(true)
  await x.go()
  expect(x.reg.metadata.deletionTimestamp).toBeTruthy()
  expect(x.objects.has(games + '/configmaps/astro-route-reservations')).toBe(true)
  expect(x.objects.has(games + '/statefulsets.apps/red')).toBe(false)
  expect(x.objects.has(games + '/persistentvolumeclaims/saved-red-0')).toBe(false)
})
it.each(['corrupt', 'compare', 'claim', 'start', 'mount'])('stops before cleanup on %s', async (what) => {
  const x = lab()
  x.mods.corrupt = what === 'corrupt'
  x.mods.compareFails = what === 'compare'
  x.mods.afterCopy = () => {
    if (what === 'claim') x.claim.metadata.uid = 'changed'
    if (what === 'start') x.sts.spec.replicas = 1
    if (what === 'mount')
      x.objects.set(games + '/pods/foreign', {
        metadata: { name: 'foreign' },
        spec: { volumes: [{ persistentVolumeClaim: { claimName: 'saved-red-0' } }] },
      })
  }
  await expect(x.go()).rejects.toThrow()
  expect(x.writes.some((w) => w.includes('/namespaces/astro-servers/'))).toBe(false)
  expect(x.services.map((s) => s.spec.replicas)).toEqual([1, 1, 1])
})
it('stops before retirement if Ctrl+C interrupts the backup helper cleanup', async () => {
  const x = lab()
  x.mods.interruptCleanup = true
  await expect(x.go()).rejects.toThrow(messages.world.interrupted)
  expect(x.writes.filter((write) => write === 'delete -l')).toHaveLength(2)
  expect(x.objects.has(router + '/configmaps/astroctl-retired-red')).toBe(false)
  expect(x.objects.has(router + '/configmaps/astroctl-deletion')).toBe(false)
  expect(x.objects.get(games + '/statefulsets.apps/red')).toBe(x.sts)
  expect(x.objects.get(games + '/persistentvolumeclaims/saved-red-0')).toBe(x.claim)
  expect(x.services.map((s) => s.spec.replicas)).toEqual([1, 1, 1])
})
it('refuses a stale registration before maintenance', async () => {
  const x = lab(true)
  x.reg.metadata.uid = 'stale'
  await expect(x.go()).rejects.toThrow()
  expect(x.writes).toEqual([])
})
it('gracefully stops the selected server before the shared maintenance window', async () => {
  const x = lab()
  x.running()
  await x.go()
  expect(x.writes[0]).toBe('stop red')
  expect(x.writes.filter((w) => w.startsWith('stop '))).toHaveLength(1)
})
it.each([
  ['static', 'operation'],
  ['static', 'target'],
  ['API-created', 'operation'],
  ['API-created', 'target'],
])('cancels deletion of the %s server on Ctrl+C during the final stop %s', async (source, step) => {
  const x = lab(source === 'API-created')
  x.running()
  x.mods.interruptStop = step
  const save = join(home, 'saved-red-0', 'world', 'SaveGames', 'SAVE_1$2026.12.25-06.10.27.savegame')
  const before = structuredClone(x.objects)
  before.delete(games + '/pods/red-0')
  before.delete(games + '/statefulsets.apps/red')
  await expect(x.go()).rejects.toThrow(messages.world.interrupted)
  expect(x.writes).toEqual(['stop red'])
  expect(x.sts.spec.replicas).toBe(0)
  expect(x.objects.get(games + '/statefulsets.apps/red')).toBe(x.sts)
  const remaining = new Map(x.objects)
  remaining.delete(games + '/statefulsets.apps/red')
  expect(remaining).toEqual(before)
  expect(readFileSync(save, 'utf8')).toBe('world')
})
it.each(['players', 'unknown', 'operation', 'profile'])('refuses %s before stopping', async (what) => {
  const x = lab()
  x.running()
  if (what === 'unknown') x.mods.unknown = true
  if (what === 'profile') x.mods.profile = false
  if (what === 'players') x.mods.players = 1
  if (what === 'operation')
    x.objects.get(router + '/configmaps/astro-router-state-red').data['state.json'] = JSON.stringify({
      server_id: 'red',
      intent: 'running',
      operations: [{ operation: { server_id: 'red', state: 'queued' } }],
    })
  await expect(x.go()).rejects.toThrow()
  expect(x.writes).toEqual([])
})
it.each(['missing', 'unknown', 'foreign'])(
  'refuses %s router capability for an API-created server',
  async (problem) => {
    const x = lab(true)
    if (problem === 'missing') x.objects.delete(router + '/pods/astro-router-control-abc-test')
    if (problem === 'unknown') x.mods.compatible = false
    if (problem === 'foreign')
      x.objects.get(router + '/replicasets.apps/astro-router-control-abc').metadata.uid = 'different'
    await expect(x.go()).rejects.toThrow()
    expect(x.writes).toEqual([])
  },
)
it('keeps the audit record and fails closed on a stuck PV and on retry', async () => {
  const x = lab()
  x.mods.pvStuck = true
  await expect(x.go()).rejects.toThrow(/persistentvolumes\/pv/)
  const journal = x.objects.get(router + '/configmaps/astroctl-retired-red')
  expect(JSON.parse(journal.data['deletion.json']).sha256).toMatch(/^[a-f0-9]{64}$/)
  const before = x.writes.length
  await expect(x.go()).rejects.toThrow()
  expect(x.writes.length).toBe(before)
})
it('keeps the static relay stopped after deleting the final route', async () => {
  const x = lab()
  writeFileSync(join(home, 'setup', 'servers.env'), 'SERVER_COUNT=1\nSERVER_1_ID=red\nPORT_red=2001\n')
  for (const [cm, key] of [
    [x.registry, 'registry.json'],
    [x.api, 'config.json'],
  ]) {
    const data = JSON.parse(cm.data[key])
    data.servers.pop()
    cm.data[key] = JSON.stringify(data)
  }
  x.origin.spec.ports.pop()
  for (const r of [...x.role.rules, ...x.stateRole.rules]) r.resourceNames.pop()
  x.services[2].spec.template.spec.containers[0].ports.pop()
  const { data } = await x.go()
  expect(data.relayStaysStopped).toBe(true)
  expect(x.role.rules).toEqual([])
  expect(x.stateRole.rules).toEqual([])
  expect(x.services.map((s) => s.spec.replicas)).toEqual([1, 1, 0])
})
