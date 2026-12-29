// From the repository root, run node --test scripts/k3s/tests/restricted-egress.mjs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import dns from 'node:dns/promises'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import {
  refusal,
  operation,
  playfab,
  publicAddress,
  forward,
} from '../../../deploy/k3s/overlays/restricted-egress/gateway.mjs'
import { restrict, audit } from '../restricted-egress.mjs'

test('accept only the configured title, origin-form HTTPS and supported methods', () => {
  const request = (override = {}) => ({
    socket: { servername: playfab },
    headers: { host: playfab },
    method: 'POST',
    url: '/Client/GetCurrentGames?sdk=UE4MKPL-1.49.201027',
    ...override,
  })
  assert.equal(refusal(request()), null)
  assert.equal(refusal(request({ url: '//Client/LoginWithCustomID?sdk=UE4MKPL-1.49.201027' })), null)
  assert.equal(operation('//Client/LoginWithCustomID?sdk=UE4MKPL-1.49.201027'), 'login')
  assert.equal(refusal(request({ method: 'GET', url: '/healthstatus' })), null)
  assert.equal(operation('/Client/GetCurrentGames?sdk=secret'), 'lobbies')
  assert.equal(operation('/fake-private-value'), 'other')
  for (const change of [
    { socket: { servername: 'unexpected.test' } },
    { socket: { servername: false } },
    { headers: { host: 'unexpected.test' } },
    { method: 'CONNECT' },
    { url: 'https://unexpected.test/' },
    { url: '//unexpected.test/' },
    { url: '///Client/LoginWithCustomID' },
    { url: '//Client/LoginWithCustomID?unexpected=1' },
    { url: '//Client/../Admin' },
    { url: '/Client/../Admin' },
    { url: '/Client/%2f' },
    { url: '/Admin/GetUsers' },
    { url: '/Client/LoginWithCustomID?unknown?SDK=x' },
  ])
    assert.ok(refusal(request(change)))
})

test('reject local, service, reserved, metadata and non-IPv4 upstream answers', () => {
  for (const ip of [
    '0.1.2.3',
    '10.43.0.1',
    '100.64.1.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.30.4.5',
    '192.168.2.3',
    '198.19.2.3',
    '203.0.113.4',
    '224.0.0.1',
    '::ffff:127.0.0.1',
    '::1',
    'bad',
  ]) {
    assert.equal(publicAddress(ip), false, ip)
  }
  assert.ok(publicAddress('20.1.2.3'))
})

test('repeat DNS on an existing client, reject a private answer, recover with a fresh TLS origin', async (t) => {
  const answers = [['20.1.1.1'], ['20.1.1.1', '10.0.0.1'], [], ['20.2.2.2']]
  const connections = []
  const failures = []
  const socket = { servername: playfab }
  t.mock.method(dns, 'resolve4', async (name) => {
    assert.equal(name, playfab)
    return answers.shift()
  })
  t.mock.method(https, 'request', (options) => {
    assert.equal(options.servername, playfab)
    assert.equal(options.agent, false)
    assert.equal(options.path, '/Client/LoginWithCustomID?sdk=UE4MKPL-1.49.201027')
    assert.deepEqual(options.headers, { host: playfab })
    connections.push(options.hostname)
    return new EventEmitter()
  })
  const req = {
    socket,
    headers: { host: playfab, 'x-forwarded-host': 'other.invalid', cookie: 'private' },
    method: 'POST',
    url: '//Client/LoginWithCustomID?sdk=UE4MKPL-1.49.201027',
    pipe() {},
  }
  for (let n = 0; n < 4; ++n) {
    const response = new EventEmitter()
    response.writeHead = (status) => {
      failures.push(status)
      return { end() {} }
    }
    await forward(req, response)
  }
  assert.deepEqual(connections, ['20.1.1.1', '20.2.2.2'])
  assert.deepEqual(failures, [502, 502])
})

const digest = JSON.parse(readFileSync('cli/updates.json')).images['astroneer-game-server']['0.1.0']
const render = JSON.parse(
  execFileSync('bash', ['scripts/k3s/render-rust-candidate.sh', 'single-node', '--digest', digest]),
)
const plan = execFileSync('bash', [
  'scripts/k3s/shared-builds.sh',
  '--context',
  'trial',
  'install',
  '1.47.12.0',
  '123',
])
const gateway = '10.43.88.10'
const labels = { 'astroneer.io/egress': 'restricted', app: 'game' }
const worlds = render.items.filter((resource) => resource.kind === 'StatefulSet')
function prepare(world) {
  const original = structuredClone(world)
  original.metadata.resourceVersion = '17'
  const patch = execFileSync(
    'jq',
    [
      '--arg',
      'server',
      original.metadata.name,
      '--arg',
      'key',
      '1.47.12.0-123',
      '--argjson',
      'plan',
      String(plan),
      '-f',
      'scripts/k3s/select-build.jq',
    ],
    { input: JSON.stringify(original) },
  )
  return JSON.parse(
    execFileSync(
      'kubectl',
      ['patch', '--local', '--type=json', '-p', String(patch), '-f', '-', '-o', 'json'],
      { input: JSON.stringify(original) },
    ),
  )
}

test('one and two prepared worlds retain their volumes and checker, legacy input stays untouched', () => {
  assert.equal(worlds.length, 2)
  for (const world of worlds) {
    assert.throws(() => restrict(world, gateway))
    const prepared = prepare(world)
    const before = structuredClone(prepared)
    const template = restrict(prepared, gateway)
    assert.deepEqual(prepared, before)
    const pod = template.spec
    assert.deepEqual(pod.dnsConfig.nameservers, [gateway])
    assert.equal(pod.dnsPolicy, 'None')
    assert.equal(template.metadata.labels['astroneer.io/egress'], 'restricted')
    assert.equal(pod.initContainers[0].name, 'restrict-egress')
    assert.deepEqual(pod.initContainers[0].securityContext.capabilities, {
      drop: ['ALL'],
      add: ['NET_ADMIN'],
    })
    assert.match(pod.initContainers[0].command.join(' '), /policy drop/)
    assert.deepEqual(pod.containers[1], before.spec.template.spec.containers[1])
    assert.ok(pod.containers[0].volumeMounts.some((m) => m.name === 'build-cache' && m.readOnly))
    assert.ok(
      pod.containers[0].volumeMounts.some((m) => m.name === 'saved' && m.subPath === 'world' && !m.readOnly),
    )
    assert.ok(!pod.volumes.some((m) => m.secret?.secretName === 'astro-playfab-tls'))
    const updated = structuredClone(prepared)
    updated.spec.template = template
    assert.deepEqual(restrict(updated, gateway), template)
    const patch = JSON.parse(
      execFileSync(
        'jq',
        [
          '--arg',
          'server',
          world.metadata.name,
          '--arg',
          'key',
          '1.47.12.0-123',
          '--argjson',
          'plan',
          String(plan),
          '-f',
          'scripts/k3s/select-build.jq',
        ],
        { input: JSON.stringify(updated) },
      ),
    )
    assert.equal(patch.find((p) => p.path.endsWith('initContainers')).value[0].name, 'restrict-egress')
  }
})

test('fail closed on active, unprepared or privileged workloads', () => {
  const base = prepare(worlds[0])
  for (const mutate of [
    (p, s) => {
      s.replicas = 1
    },
    (p) => {
      p.hostNetwork = true
    },
    (p) => {
      p.containers[1].securityContext.capabilities.add = ['NET_ADMIN']
    },
    (p) => {
      p.containers[0].args = ['serve']
    },
    (p) => {
      p.initContainers[0].args[1] = 'install'
    },
    (p) => {
      p.initContainers[0].volumeMounts[0].readOnly = false
    },
    (p) => {
      p.volumes.find((v) => v.name === 'build-cache').hostPath.path = '/tmp'
    },
    (p) => {
      p.containers[0].volumeMounts.find((v) => v.name === 'build-scripts').name = 'unexpected'
    },
    (p) => {
      p.volumes.push({ name: 'host', hostPath: { path: '/tmp' } })
    },
    (p) => {
      p.hostAliases = [{ ip: '10.0.0.1', hostnames: [playfab] }]
    },
    (p) => {
      p.initContainers.push({ ...p.initContainers[1], name: 'unapproved' })
    },
    (p) => {
      p.containers[0].volumeMounts[0].readOnly = false
    },
    (p) => {
      p.containers[0].env = [{ name: 'HTTPS_PROXY', value: 'http://proxy' }]
    },
  ]) {
    const world = structuredClone(base)
    mutate(world.spec.template.spec, world.spec)
    assert.throws(() => restrict(world, gateway))
  }
  assert.throws(() => restrict(base, '127.0.0.1'))
  assert.throws(() => restrict(base, '10.43.0.1; false'))
})

test('fail on additive grants, including namespace-wide and expression selectors', () => {
  const policy = (selector) => ({ spec: { podSelector: selector, egress: [{}] } })
  for (const selector of [
    {},
    { matchLabels: labels },
    { matchLabels: { 'statefulset.kubernetes.io/pod-name': 'factory-0' } },
    { matchExpressions: [{ key: 'foo', operator: 'DoesNotExist' }] },
  ]) {
    assert.throws(() => audit([policy(selector)], labels))
  }
  audit([policy({ matchLabels: { app: 'other' } }), { spec: { podSelector: {}, ingress: [{}] } }], labels)
})

test('reject extra access to the build cache, control plane and gateway key', () => {
  const base = prepare(worlds[0])
  const key = 'astro-playfab-tls'
  for (const mutate of [
    (p) => p.containers[0].volumeMounts.push({ name: 'build-cache', mountPath: '/extra' }),
    (p) => p.containers[1].volumeMounts.push({ name: 'build-cache', mountPath: '/extra' }),
    (p) => p.initContainers[1].volumeMounts.push({ name: 'build-cache', mountPath: '/extra' }),
    (p) => p.volumes.push({ name: 'credential', secret: { secretName: key } }),
    (p) => p.volumes.push({ name: 'other', persistentVolumeClaim: { claimName: 'saved-second-0' } }),
    (p) => p.volumes.push({ name: 'token', projected: { sources: [{ serviceAccountToken: { path: 'token' } }] } }),
    (p) => p.volumes.push({ name: 'key', projected: { sources: [{ secret: { name: key } }] } }),
    (p) => { p.containers[0].env = [{ name: 'KEY', valueFrom: { secretKeyRef: { name: key, key: 'tls.key' } } }] },
    (p) => { p.containers[0].env = [{ name: 'ASTRO_PORT', value: '1' }, { name: 'ASTRO_PORT', value: '2' }] },
  ]) {
    const world = structuredClone(base)
    mutate(world.spec.template.spec)
    assert.throws(() => restrict(world, gateway))
  }
})
