// Run from a reviewed checkout. Preview by default, one stopped direct world at a time.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { BlockList, isIPv4 } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const overlay = 'deploy/k3s/overlays/restricted-egress'
const namespace = 'astro-servers'
const service = 'astro-playfab'
const caName = 'astro-playfab-ca'
const secret = 'astro-playfab-tls'
const title = '5ea1.playfabapi.com'
const label = 'astroneer.io/egress'
const trust = '/etc/ssl/certs/ca-certificates.crt'
const digest = JSON.parse(readFileSync('cli/updates.json')).images['astroneer-game-server']['0.1.0']
const image = 'ghcr.io/astroneer-cluster/astroneer-game-server@' + digest

function requireThat(ok, message) {
  if (!ok) throw Error(message)
}

function run(command, args, input) {
  return execFileSync(command, args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'inherit'] })
}

// The private CA signs one gateway leaf. Only the leaf key leaves this temporary directory.
function issue() {
  const dir = mkdtempSync(join(tmpdir(), 'astro-playfab-'))
  const file = (name) => join(dir, name)
  const request = ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
  try {
    run('openssl', [
      ...request,
      '-x509',
      '-days',
      '30',
      '-subj',
      '/CN=Astro trial CA',
      '-addext',
      'basicConstraints=critical,CA:TRUE,pathlen:0',
      '-keyout',
      file('ca.key'),
      '-out',
      file('ca.crt'),
    ])
    run('openssl', [...request, '-subj', '/CN=' + title, '-keyout', file('tls.key'), '-out', file('tls.csr')])
    writeFileSync(
      file('extensions'),
      'subjectAltName=DNS:' + title + '\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n',
    )
    run('openssl', [
      'x509',
      '-req',
      '-days',
      '29',
      '-in',
      file('tls.csr'),
      '-CA',
      file('ca.crt'),
      '-CAkey',
      file('ca.key'),
      '-extfile',
      file('extensions'),
      '-out',
      file('tls.crt'),
    ])
    const data = Object.fromEntries(
      ['tls.crt', 'tls.key', 'ca.crt'].map((key) => [key, readFileSync(file(key), 'base64')]),
    )
    return {
      apiVersion: 'v1',
      kind: 'Secret',
      type: 'kubernetes.io/tls',
      metadata: { name: secret },
      immutable: true,
      data,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function deploy(k) {
  const get = (kind, name, field) => k(['get', kind, name, '--ignore-not-found', '-o', 'jsonpath=' + field])
  if (!get('secret', secret, '{.metadata.name}')) k(['create', '-f', '-'], JSON.stringify(issue()))
  const ca = Buffer.from(get('secret', secret, '{.data.ca\\.crt}'), 'base64').toString()
  requireThat(ca.startsWith('-----BEGIN CERTIFICATE-----'), 'Missing trial CA')
  if (!get('configmap', caName, '{.metadata.name}')) {
    k(
      ['create', '-f', '-'],
      JSON.stringify({
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: caName },
        immutable: true,
        data: { 'ca.crt': ca },
      }),
    )
  }
  requireThat(get('configmap', caName, '{.data.ca\\.crt}') === ca, 'Gateway CA mismatch')
  console.log(k(['apply', '-k', overlay]))
  console.log(k(['rollout', 'status', 'deployment/' + service, '--timeout=180s']))
}

function firewall(address) {
  const privateRanges = new BlockList()
  privateRanges.addSubnet('10.0.0.0', 8)
  privateRanges.addSubnet('172.16.0.0', 12)
  privateRanges.addSubnet('192.168.0.0', 16)
  requireThat(isIPv4(address) && privateRanges.check(address), 'Expected a private IPv4 Service address')
  // The first init container runs in the workload network namespace. It has no storage or credentials.
  const script = `nft -f - <<'RULES'
add table inet astro
flush table inet astro
table inet astro {
  chain output {
    type filter hook output priority filter; policy drop;
    oifname "lo" accept
    ct state established ct direction reply accept
    ip daddr ${address} udp dport 53 accept
    ip daddr ${address} tcp dport { 53, 443 } accept
    counter drop
  }
}
RULES
nft list chain inet astro output | grep -q 'policy drop'
# A failed connection alone is ambiguous. Require the filter to count the drop.
nc -z -w 1 "$NODE_IP" 10250 && exit 1
nft list chain inet astro output | grep -Eq 'counter packets [1-9]'
dig +time=3 +tries=1 +short ${title} A | grep -Fxq '${address}'
dig +tcp +time=3 +tries=1 +short ${title} A | grep -Fxq '${address}'
test -z "$(dig +time=3 +tries=1 +short example.org A)"
echo 'Pod output filter and scoped DNS verified'`
  return {
    name: 'restrict-egress',
    image:
      'docker.io/nicolaka/netshoot@sha256:7f08c4aff13ff61a35d30e30c5c1ea8396eac6ab4ce19fd02d5a4b3b5d0d09a2',
    command: ['/bin/sh', '-ec', script],
    env: [{ name: 'NODE_IP', valueFrom: { fieldRef: { fieldPath: 'status.hostIP' } } }],
    securityContext: {
      runAsUser: 0,
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ['ALL'], add: ['NET_ADMIN'] },
    },
  }
}

function endpoint(config, name, flag) {
  const index = config.args.indexOf(flag)
  return config.env?.find((e) => e.name === name)?.value ?? (index >= 0 ? config.args[index + 1] : undefined)
}

function supportedVolume(volume, server) {
  if (volume.name === 'build-cache') return Boolean(volume.hostPath)
  if (volume.name === 'build-source') return Boolean(volume.persistentVolumeClaim)
  if (volume.name === 'checker-health-tls') return volume.secret?.secretName === server + '-checker-health-tls'
  if (volume.name === 'management-client-ca') return volume.secret?.secretName === 'checker-management-client-ca'
  return Boolean(volume.configMap || volume.emptyDir)
}

function scopedAccess(container) {
  const mounts = container.volumeMounts ?? []
  const count = (name) => mounts.filter((m) => m.name === name).length
  const preparing = container.name === 'prepare-build'
  const usesBuild = preparing || container.name === 'game'
  const env = container.env ?? []
  return (
    count('build-cache') === Number(usesBuild) &&
    count('build-scripts') === Number(usesBuild) &&
    count('build-source') === Number(preparing) &&
    (container.name === 'checker' || (!count('checker-health-tls') && !count('management-client-ca'))) &&
    !container.volumeDevices?.length &&
    !container.envFrom?.length &&
    new Set(env.map((e) => e.name)).size === env.length &&
    !env.some((e) => e.valueFrom?.secretKeyRef || /proxy/i.test(e.name))
  )
}

function preparedVolumes(pod, game, build) {
  const source = pod.volumes.find((v) => v.name === 'build-source')?.persistentVolumeClaim
  const cache = pod.volumes.find((v) => v.name === 'build-cache')?.hostPath
  return (
    source?.claimName === 'astro-game-builds' &&
    source.readOnly &&
    cache?.path === '/var/lib/astroneer/build-cache' &&
    cache.type === 'Directory' &&
    build.volumeMounts.some((m) => m.name === 'build-source' && m.mountPath === '/builds' && m.readOnly) &&
    build.volumeMounts.some((m) => m.name === 'build-scripts' && m.mountPath === '/scripts' && m.readOnly) &&
    build.volumeMounts.some((m) => m.name === 'build-cache' && m.mountPath === '/cache') &&
    game.volumeMounts.some((m) => m.name === 'build-scripts' && m.readOnly && m.mountPath === '/config') &&
    game.volumeMounts.some(
      (m) =>
        m.name === 'build-cache' &&
        m.readOnly &&
        m.mountPath === '/astrotux/AstroneerServer' &&
        m.subPath === build.args.slice(2).join('-'),
    ) &&
    game.volumeMounts.some(
      (m) =>
        m.name === 'saved' &&
        m.subPath === 'world' &&
        !m.readOnly &&
        m.mountPath === '/astrotux/AstroneerServer/Astro/Saved',
    )
  )
}

export function restrict(sts, address) {
  const { metadata, spec } = sts
  const template = structuredClone(spec.template)
  const pod = template.spec
  const labels = template.metadata.labels
  const retention = spec.persistentVolumeClaimRetentionPolicy
  requireThat(
    metadata.namespace === namespace &&
      metadata.resourceVersion &&
      !metadata.deletionTimestamp &&
      !metadata.ownerReferences?.length &&
      labels['app.kubernetes.io/name'] === 'astroneer-game' &&
      labels['app.kubernetes.io/instance'] === metadata.name &&
      !Object.keys(labels).some((k) => k.includes('registration')) &&
      spec.replicas === 0 &&
      retention?.whenDeleted === 'Retain' &&
      retention.whenScaled === 'Retain' &&
      spec.volumeClaimTemplates.some((c) => c.metadata.name === 'saved'),
    'Expected a stopped static world with retained storage',
  )
  requireThat(
    !pod.hostNetwork &&
      !pod.hostPID &&
      !pod.hostIPC &&
      !pod.shareProcessNamespace &&
      !pod.hostAliases?.length &&
      pod.automountServiceAccountToken === false &&
      pod.volumes.every((volume) => supportedVolume(volume, metadata.name)) &&
      pod.containers.length === 2 &&
      pod.containers.some((c) => c.name === 'checker'),
    'Unexpected game Pod isolation',
  )
  const game = pod.containers.find((c) => c.name === 'game')
  const init = pod.initContainers.filter((c) => c.name !== 'restrict-egress')
  const build = init[0]
  const config = init.find((c) => c.name === 'configure-game')
  requireThat(
    init.every((c) =>
      ['prepare-build', 'initialize-storage', 'stage-stop', 'configure-game'].includes(c.name),
    ) &&
      build.name === 'prepare-build' &&
      build.image === image &&
      build.command?.join(' ') === '/bin/bash' &&
      build.args?.[0] === '/scripts/prepare.sh' &&
      build.args[1] === 'cache' &&
      build.args.length === 4 &&
      config &&
      game?.image === image &&
      game.command?.join(' ') === '/usr/local/bin/astro-game-launcher' &&
      isDeepStrictEqual(game.args, ['start', '-c', '/config/launcher.toml']) &&
      preparedVolumes(pod, game, build),
    'Select the pinned prepared build first',
  )
  for (const c of [...init, ...pod.containers]) {
    const sc = c.securityContext
    requireThat(
      !sc?.privileged &&
        sc?.allowPrivilegeEscalation === false &&
        !sc.capabilities?.add?.length &&
        sc.capabilities?.drop?.includes('ALL') &&
        scopedAccess(c),
      'Unexpected privileges, mounts or environment in ' + c.name,
    )
  }
  const ip = endpoint(config, 'PUBLIC_IP', '--public-ip')
  const port = endpoint(config, 'SERVER_PORT', '--public-port')
  requireThat(
    isIPv4(ip) && game.ports.some((p) => p.protocol === 'UDP' && String(p.containerPort) === port),
    'Explicit game address and port required',
  )
  labels[label] = 'restricted'
  pod.dnsPolicy = 'None'
  pod.dnsConfig = { nameservers: [address] }
  pod.initContainers = [firewall(address), ...init]
  pod.volumes = [
    ...pod.volumes.filter((v) => v.name !== caName),
    { name: caName, configMap: { name: caName } },
  ]
  game.volumeMounts = [
    ...game.volumeMounts.filter((v) => v.name !== caName),
    { name: caName, mountPath: trust, subPath: 'ca.crt', readOnly: true },
  ]
  const settings = { SSL_CERT_FILE: trust, ASTRO_PUBLIC_IP: ip, ASTRO_PORT: port }
  game.env = [
    ...(game.env ?? []).filter((e) => !Object.hasOwn(settings, e.name)),
    ...Object.entries(settings).map(([name, value]) => ({ name, value })),
  ]
  return template
}

export function audit(policies, labels) {
  for (const policy of policies) {
    if (!policy.spec.egress?.length) continue
    const selector = policy.spec.podSelector.matchLabels ?? {}
    // StatefulSets add labels at Pod creation. Only an explicit mismatch rules out overlap.
    if (Object.entries(selector).some(([key, value]) => Object.hasOwn(labels, key) && labels[key] !== value))
      continue
    throw Error('Unexpected additive egress policy ' + policy.metadata?.name)
  }
}

function select(k, server, apply) {
  const get = (...args) => JSON.parse(k(['get', ...args, '-o', 'json']))
  // Compare the deployed intermediary to this checkout before trusting its ClusterIP.
  // The overlay contains no credentials. Keep the generated Secret outside the diff.
  try {
    k(['diff', '-k', overlay])
  } catch {
    throw Error('Cannot verify gateway resources. Review the gateway preview and deployed overlay.')
  }
  const deployment = get('deployment', service)
  requireThat(
    deployment.status?.readyReplicas === 1 &&
      deployment.status.updatedReplicas === 1 &&
      deployment.status.observedGeneration === deployment.metadata.generation &&
      get('configmap', caName).immutable,
    'Expected a ready gateway and immutable public CA',
  )
  const svc = get('service', service)
  const ports = svc.spec.ports.map((p) => [p.protocol, p.port, p.targetPort].join('/')).sort()
  requireThat(
    svc.spec.type === 'ClusterIP' &&
      !svc.spec.externalIPs?.length &&
      isDeepStrictEqual(svc.spec.selector, { 'app.kubernetes.io/name': service }) &&
      isDeepStrictEqual(ports, ['TCP/443/9443', 'TCP/53/1053', 'UDP/53/1053']),
    'Unexpected gateway Service',
  )
  const sts = get('statefulset', server)
  const template = restrict(sts, svc.spec.clusterIP)
  const relay = JSON.parse(k(['get', 'deployment', 'astro-router-relay', '-n', 'astro-router', '-o', 'json']))
  const port = template.spec.containers
    .find((c) => c.name === 'game')
    .ports.find((p) => p.protocol === 'UDP').containerPort
  requireThat(
    relay.spec.template.spec.containers.some(
      (c) =>
        c.name === 'relay' &&
        c.ports.some((p) => p.name === server && p.hostPort === port && p.protocol === 'UDP'),
    ),
    'Expected a static direct listener',
  )
  const policies = get('networkpolicy').items
  const expected = 'restricted-game-egress'
  const policy = policies.find((p) => p.metadata.name === expected)
  requireThat(
    policy &&
      isDeepStrictEqual(policy.spec, {
        podSelector: { matchLabels: { [label]: 'restricted' } },
        policyTypes: ['Egress'],
        egress: [
          {
            to: [{ podSelector: { matchLabels: { 'app.kubernetes.io/name': service } } }],
            ports: [
              { protocol: 'UDP', port: 1053 },
              { protocol: 'TCP', port: 1053 },
              { protocol: 'TCP', port: 9443 },
            ],
          },
        ],
      }),
    'Missing or altered restricted egress policy',
  )
  audit(
    policies.filter((p) => p !== policy),
    template.metadata.labels,
  )
  const config = template.spec.volumes.find((v) => v.name === 'build-scripts').configMap.name
  const cm = get('configmap', config)
  requireThat(
    cm.immutable &&
      cm.data['launcher.toml'] === readFileSync('deploy/k3s/base/game-config/launcher.toml', 'utf8') &&
      cm.data['prepare.sh'] === readFileSync('deploy/k3s/overlays/shared-builds/prepare.sh', 'utf8'),
    'Unexpected build scripts or enabled optional integrations',
  )
  requireThat(
    get('pods').items.every(
      (p) =>
        p.metadata.name !== server + '-0' &&
        !p.spec.volumes?.some((v) => v.persistentVolumeClaim?.claimName === 'saved-' + server + '-0'),
    ),
    'World still in use',
  )
  const patch = [
    { op: 'test', path: '/metadata/resourceVersion', value: sts.metadata.resourceVersion },
    { op: 'add', path: '/metadata/labels/astroneer.io~1egress', value: 'restricted' },
    { op: 'replace', path: '/spec/template', value: template },
  ]
  if (!apply) return console.log(JSON.stringify(patch, null, 2))
  const dir = mkdtempSync(join(tmpdir(), 'astro-egress-'))
  try {
    const file = join(dir, 'patch.json')
    writeFileSync(file, JSON.stringify(patch), { mode: 0o600 })
    console.log(k(['patch', 'statefulset', server, '--type=json', '--patch-file', file]))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const apply = args.at(-1) === '--apply'
  if (apply) args.pop()
  const [flag, context, command, server] = args
  requireThat(
    flag === '--context' &&
      /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]*$/.test(context) &&
      ((args.length === 3 && command === 'gateway') ||
        (args.length === 4 && command === 'select' && /^[a-z]([a-z0-9-]{0,38}[a-z0-9])?$/.test(server))),
    'usage: node scripts/k3s/restricted-egress.mjs --context CONTEXT gateway|select SERVER [--apply]',
  )
  const k = (args, input) => run('kubectl', ['--context', context, '-n', namespace, ...args], input)
  if (command === 'select') select(k, server, apply)
  else if (apply) deploy(k)
  else console.log(run('kubectl', ['kustomize', overlay]))
}
