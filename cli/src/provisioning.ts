import { spawnSync } from 'node:child_process'
import { X509Certificate, createPrivateKey, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual as equal } from 'node:util'
import { context } from './deploy.js'
import { privateFile } from './profile.js'
import { active, ISSUER } from './admission-policy.js'
import {
  INVENTORY,
  parse,
  owned,
  merge,
  requireCondition as ensure,
  type Resource,
} from './inventory-pool.js'

type Run = (args: string[], input?: string) => string
type Target = { context: string; apply?: boolean }
type IssuerOptions = Target & {
  ca: string
  key: string
  clientCa: string
  watch?: boolean
  impersonateIssuer?: boolean
}
function execute(file: string, args: string[], input?: string) {
  const result = spawnSync(file, args, {
    input,
    encoding: 'utf8',
    timeout: 20000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  // Never pass subprocess stderr, kubectl inputs or errors containing Secret data to the caller.
  if (result.status !== 0) throw Error(file + ' 실행 실패. 권한과 설정, 리소스 상태를 확인하세요.')
  return result.stdout
}
const kubectl: Run = (args, input) => execute('kubectl', args, input)
function reader(run: Run, base: string[]) {
  return (kind: string, name: string) => {
    const value = run([...base, 'get', kind, name, '--ignore-not-found', '-o', 'json'])
    if (!value.trim()) return null
    const obj = JSON.parse(value)
    ensure(obj.metadata.name === name && !obj.metadata.deletionTimestamp)
    return obj
  }
}
const servers = 'astro-servers'
const router = 'astro-router'
export function reservations(
  _home: string,
  opts: Target & { inventory: string; registry: string },
  run: Run = kubectl,
) {
  const base = ['--context', context(opts.context), '--request-timeout=5s']
  const read = (namespace: string, name: string) => reader(run, [...base, '-n', namespace])('configmap', name)
  const lines: string[] = []
  const writes: Resource[] = []
  function plan(namespace: string, name: string, key: string, value: Resource, current?: Resource) {
    if (current) ensure(current.metadata.resourceVersion)
    const obj = current ?? { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace, name }, data: {} }
    obj.data[key] = JSON.stringify(value)
    const action = current ? 'replace' : 'create'
    writes.push({ obj, action, namespace, name, key, value })
    lines.push(namespace + '/' + name + ' ' + action)
  }
  const cm = read(servers, INVENTORY)
  const live = cm ? parse(cm.data['reservations.json']) : null
  if (cm) ensure(live)
  const desired = parse(readFileSync(opts.inventory, 'utf8'))
  const merged = merge(live, desired, parse(readFileSync(opts.registry, 'utf8')))
  for (const slot of merged.slots) {
    if (slot.ingress === 'direct' || slot.owner?.kind === 'legacy') continue
    const name = 'astro-router-slot-state-' + slot.id
    const state = read(router, name)
    if (state) {
      const record = parse(state.data['state.json'])
      ensure(
        record &&
          typeof record === 'object' &&
          !Array.isArray(record) &&
          (!Object.keys(record).length || slot.owner),
      )
      lines.push('Preserving ' + name)
    } else {
      ensure(!slot.owner)
      plan(router, name, 'state.json', {})
    }
  }
  if (!equal(live, merged)) plan(servers, INVENTORY, 'reservations.json', merged, cm)
  if (opts.apply)
    for (const { obj, action, namespace, name, key, value } of writes) {
      run([...base, '-n', namespace, action, '-f', '-'], JSON.stringify(obj))
      const confirmed = read(namespace, name)
      ensure(confirmed && equal(parse(confirmed.data[key]), value))
    }
  lines.push('Inventory checked. Existing bindings retained.')
  return { applied: !!opts.apply, result: lines.join('\n') }
}

function credentials(opts: IssuerOptions) {
  const ca = new X509Certificate(readFileSync(opts.ca))
  const clientCa = readFileSync(opts.clientCa)
  const trust = new X509Certificate(clientCa)
  const now = Date.now()
  for (const cert of [ca, trust])
    ensure(cert.ca && cert.validFromDate.getTime() <= now && now < cert.validToDate.getTime())
  ensure(ca.checkPrivateKey(createPrivateKey(privateFile(opts.key, 65536))))
  return { ca, clientCa }
}
type Credentials = ReturnType<typeof credentials>

function sign(opts: IssuerOptions, { ca, clientCa }: Credentials, dns: string) {
  // Supplying a minimal req config without default_keyfile keeps the new key on stdout.
  const days = Math.min(30, Math.floor((ca.validToDate.getTime() - Date.now() - 60_000) / 86_400_000))
  ensure(days > 0)
  const result = execute(
    'openssl',
    [
      'req',
      '-new',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-config',
      '-',
      '-subj',
      '/CN=astro-checker',
      '-addext',
      'subjectAltName=DNS:' + dns,
      '-addext',
      'extendedKeyUsage=serverAuth',
      '-x509',
      '-CA',
      resolve(opts.ca),
      '-CAkey',
      resolve(opts.key),
      '-passin',
      'pass:',
      '-days',
      String(days),
      '-sha256',
      '-set_serial',
      '0x' + randomBytes(16).toString('hex'),
    ],
    '[req]\ndistinguished_name=dn\n[dn]\n',
  )
  const key = result.match(/-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----\r?\n/)?.[0]
  const cert = result.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----\r?\n/)?.[0]
  ensure(key && cert)
  return {
    'tls.crt': Buffer.from(cert).toString('base64'),
    'tls.key': Buffer.from(key).toString('base64'),
    'client-ca.crt': clientCa.toString('base64'),
  }
}

function checkData(data: Resource, { ca, clientCa }: Credentials, dns: string) {
  ensure(equal(Object.keys(data).sort(), ['client-ca.crt', 'tls.crt', 'tls.key']))
  function decode(name: string) {
    const bytes = Buffer.from(data[name], 'base64')
    ensure(bytes.toString('base64') === data[name])
    return bytes
  }
  const cert = new X509Certificate(decode('tls.crt'))
  ensure(cert.checkIssued(ca) && cert.verify(ca.publicKey) && cert.subjectAltName === 'DNS:' + dns)
  ensure(!cert.ca && equal(cert.keyUsage, ['1.3.6.1.5.5.7.3.1']))
  ensure(
    decode('client-ca.crt').equals(clientCa) && cert.checkPrivateKey(createPrivateKey(decode('tls.key'))),
  )
  const now = Date.now(),
    expiry = cert.validToDate
  ensure(cert.validFromDate.getTime() <= now && now < expiry.getTime() && expiry <= ca.validToDate)
  return expiry.toISOString().replace('.000Z', 'Z')
}

function reconcile(record: Resource, opts: IssuerOptions, trust: Credentials, run: Run, base: string[]) {
  const read = reader(run, base)
  const { name, uid } = record.metadata
  function confirm(current: Resource) {
    ensure(
      current.metadata.uid === uid &&
        current.metadata.name === name &&
        current.status.stage === 'prepare_resources',
    )
    active(current)
    owned(parse(read('configmap', INVENTORY).data['reservations.json']), current)
  }
  confirm(record)
  const labels = { 'games.astroneer-cluster.github.io/registration-uid': uid }
  const secretName = name + '-checker-health-tls',
    markerName = name + '-checker-ready',
    dnsName = name + '-checker.astro-servers.svc'
  function create(kind: string, name: string, data: Resource) {
    const obj = { apiVersion: 'v1', kind, metadata: { name, labels }, immutable: true, data }
    run([...base, 'create', '-f', '-'], JSON.stringify(obj))
    return read(kind.toLowerCase(), name)
  }
  let marker = read('configmap', markerName)
  let secret = read('secret', secretName)
  if (!secret) {
    ensure(!marker)
    const data = sign(opts, trust, dnsName)
    checkData(data, trust, dnsName)
    secret = create('Secret', secretName, data)
  }
  ensure(secret.immutable === true && equal(secret.metadata.labels, labels))
  const notAfter = checkData(secret.data, trust, dnsName)
  const ready = { registrationUid: uid, secretName, dnsName, notAfter }
  const created = !marker
  if (created) {
    confirm(read('astroneerserver', name))
    marker = create('ConfigMap', markerName, ready)
  }
  ensure(marker.immutable === true && equal(marker.metadata.labels, labels) && equal(marker.data, ready))
  return name + (created ? ' checker certificate issued' : ' checker certificate verified')
}

export async function issue(_home: string, opts: IssuerOptions, run: Run = kubectl) {
  if (!opts.apply) throw Error('인증서 발급에는 전용 kubeconfig와 --apply가 필요합니다.')
  const base = ['--context', context(opts.context), '-n', servers, '--request-timeout=5s']
  if (opts.impersonateIssuer) base.push('--as', ISSUER)
  const trust = credentials(opts)
  const blocked = 'Checker issuance blocked. Check registration, PKI and resource ownership.'
  for (;;) {
    const records = JSON.parse(run([...base, 'get', 'astroneerservers', '-o', 'json']))
    const lines: string[] = []
    for (const record of records.items) {
      if (record.status?.stage !== 'prepare_resources' || record.status.state !== 'running') continue
      try {
        const result = reconcile(record, opts, trust, run, base)
        if (opts.watch) {
          if (result.endsWith(' issued')) console.error(result)
        } else lines.push(result)
      } catch {
        if (!opts.watch) throw Error(blocked)
        console.error(blocked)
      }
    }
    if (!opts.watch) return { result: lines.join('\n') }
    await delay(2000)
  }
}
