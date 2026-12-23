import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { reservations, issue } from '../src/provisioning.js'
import { INVENTORY } from '../src/inventory-pool.js'

const fixture = (name: string) => JSON.parse(readFileSync('scripts/k3s/fixtures/' + name + '.json', 'utf8'))
function setup() {
  const home = mkdtempSync(join(tmpdir(), 'guard-'))
  const inventory = join(home, 'desired.json')
  const registry = 'deploy/k3s/base/management/registry.json'
  const pool = fixture('reservations-v2')
  const registration = fixture('first-start').registration
  Object.assign(registration.status, {
    stage: 'prepare_resources',
    deadline: '2099-01-01T00:00:00Z',
    resourcesPrepared: false,
  })
  const desired = structuredClone(pool)
  delete desired.slots[2].owner
  writeFileSync(inventory, JSON.stringify(desired))
  const resources = new Map<string, any>()
  const writes: any[] = []
  const run = (args: string[], input?: string) => {
    expect(args.slice(0, 2)).toEqual(['--context', 'isolated'])
    const idx = args.indexOf('get')
    if (idx >= 0) {
      if (args[idx + 1] === 'astroneerservers') return JSON.stringify({ items: [registration] })
      if (args[idx + 1] === 'astroneerserver') return JSON.stringify(registration)
      return JSON.stringify(resources.get(args[idx + 2])) ?? ''
    }
    const obj = JSON.parse(input!)
    expect(args).toContain(resources.has(obj.metadata.name) ? 'replace' : 'create')
    writes.push(obj)
    resources.set(obj.metadata.name, structuredClone(obj))
    return ''
  }
  const opts = { context: 'isolated', inventory, registry }
  return { home, opts, pool, resources, writes, run, registration }
}
it('previews without writes and conditionally appends without changing existing assignments', () => {
  const { home, opts, pool, resources, writes, run } = setup()
  try {
    reservations(home, opts, run)
    expect(writes).toHaveLength(0)
    const live = structuredClone(pool)
    live.slots.pop()
    resources.set(INVENTORY, {
      metadata: { name: INVENTORY, resourceVersion: '15', labels: { other: 'ok' } },
      data: { 'reservations.json': JSON.stringify(live), other: 'value' },
    })
    resources.set('astro-router-slot-state-slot-03', {
      metadata: { name: 'astro-router-slot-state-slot-03' },
      data: { 'state.json': '{"preserve":true}' },
    })
    reservations(home, { ...opts, apply: true }, run)
    expect(writes).toHaveLength(2)
    expect(writes[0].metadata.name).toBe('astro-router-slot-state-slot-04')
    expect(writes[1].metadata).toEqual({ name: INVENTORY, resourceVersion: '15', labels: { other: 'ok' } })
    expect(writes[1].data.other).toBe('value')
    expect(JSON.parse(writes[1].data['reservations.json'])).toEqual(pool)
    reservations(home, { ...opts, apply: true }, run)
    expect(writes).toHaveLength(2)
    resources.get('astro-router-slot-state-slot-04').data['state.json'] = '{"owner":"other"}'
    expect(() => reservations(home, { ...opts, apply: true }, run)).toThrow()
    expect(writes).toHaveLength(2)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
it('rejects implicit or flag-shaped contexts and requires explicit signing approval', async () => {
  const { home, opts, run } = setup()
  try {
    for (const context of ['', '--kubeconfig', 'a\nb'])
      expect(() => reservations(home, { ...opts, context }, run)).toThrow()
    await expect(issue(home, { ...opts, ca: '', clientCa: '', key: '' }, run)).rejects.toThrow('--apply')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
it('creates one CA-signed checker identity, verifies it on retry and refuses stale or tampered data', async () => {
  const { home, pool, resources, writes, run, registration } = setup()
  try {
    const ca = join(home, 'ca.crt'),
      key = join(home, 'ca.key'),
      clientCa = join(home, 'client-ca.crt')
    for (const path of [ca, clientCa])
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'ec',
          '-pkeyopt',
          'ec_paramgen_curve:prime256v1',
          '-subj',
          '/CN=test root',
          '-days',
          '7',
          '-nodes',
          '-addext',
          'basicConstraints=critical,CA:TRUE',
          '-keyout',
          path === ca ? key : clientCa + '.key',
          '-out',
          path,
        ],
        { stdio: 'ignore' },
      )
    const opts = { context: 'isolated', ca, key, clientCa, apply: true }
    resources.set(INVENTORY, {
      metadata: { name: INVENTORY },
      data: { 'reservations.json': JSON.stringify(pool) },
    })
    const result = await issue(home, opts, run)
    expect(writes).toHaveLength(2)
    const [secret, marker] = writes
    expect(secret.kind).toBe('Secret')
    expect(secret.immutable).toBe(true)
    const cert = new X509Certificate(Buffer.from(secret.data['tls.crt'], 'base64'))
    const root = new X509Certificate(readFileSync(ca))
    expect(cert.verify(root.publicKey)).toBe(true)
    expect(cert.subjectAltName).toBe('DNS:contract-test-checker.astro-servers.svc')
    expect(cert.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1'])
    expect(cert.validToDate <= root.validToDate).toBe(true)
    expect(cert.checkPrivateKey(createPrivateKey(Buffer.from(secret.data['tls.key'], 'base64')))).toBe(true)
    expect(JSON.stringify(result)).not.toContain(secret.data['tls.key'])
    expect(marker.data).toEqual({
      registrationUid: registration.metadata.uid,
      secretName: secret.metadata.name,
      dnsName: 'contract-test-checker.astro-servers.svc',
      notAfter: cert.validToDate.toISOString().replace('.000Z', 'Z'),
    })
    await issue(home, opts, run)
    expect(writes).toHaveLength(2)
    resources.get(secret.metadata.name).data['tls.key'] = Buffer.from('bad private key').toString('base64')
    await expect(issue(home, opts, run)).rejects.toThrow()
    resources.delete(secret.metadata.name)
    await expect(issue(home, opts, run)).rejects.toThrow()
    resources.delete(marker.metadata.name)
    registration.metadata.uid = 'replaced'
    await expect(issue(home, opts, run)).rejects.toThrow()
    expect(writes).toHaveLength(2)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
it('rejects an explicit null service port before writing reservation state', () => {
  const { home, opts, run, writes } = setup()
  try {
    const invalid = JSON.parse(readFileSync(opts.registry, 'utf8'))
    invalid.servers[0].game_service_port = null
    const registry = join(home, 'bad-registry.json')
    writeFileSync(registry, JSON.stringify(invalid))
    expect(() => reservations(home, { ...opts, registry, apply: true }, run)).toThrow()
    expect(writes).toHaveLength(0)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
