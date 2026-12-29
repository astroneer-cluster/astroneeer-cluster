import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { messages } from '../src/messages/index.js'
import { connection, offerMapping, cleanupMapping, retryCleanup, gatewaySources } from '../src/gateway.js'

let home: string
const ip = '192.168.0.9'
const wan = '198.51.100.7'
const address = 'http://192.168.0.1:8000'
const active = 'SERVER_COUNT=1\nSERVER_1_ID=base\nPORT_base=8777\n'
function network(mode = 'router') {
  writeFileSync(
    join(home, 'setup/network.env'),
    `CONNECTION_base=${mode}\nADDRESS_base=${wan}\nLAN_base=${ip}\n`,
    { mode: 0o600 },
  )
}
function retire() {
  writeFileSync(join(home, 'setup/servers.env'), 'SERVER_COUNT=0\nRETIRED_base=8777\n')
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gateway-'))
  mkdirSync(join(home, 'setup'), { mode: 0o700 })
  writeFileSync(join(home, 'setup/servers.env'), active, { mode: 0o600 })
  network()
})
afterEach(() => rmSync(home, { recursive: true, force: true }))
function gateway() {
  const state = {
    entry: '',
    unavailable: false,
    writes: [] as string[],
    badReadback: false,
    gateway: '192.168.0.1',
    extraRoot: '',
    footer: '',
    control: address + '/control',
    target: ip,
    workload: 'base-1',
    managed: false,
    observed: 3,
    replicas: 1,
    wan,
  }
  const run = vi.fn((command: string, args: string[]) => {
    if (command === 'kubectl') {
      const resource = args[5]
      if (resource === 'configmap/astroctl-deletion') return ''
      if (resource === 'configmap/astroctl-retired-base')
        return JSON.stringify({
          immutable: true,
          data: {
            'deletion.json': JSON.stringify({
              server: 'base',
              endpoint: wan + ':8777',
              resources: [
                { name: 'base', type: 'statefulsets.apps', namespace: 'astro-servers', uid: state.workload },
              ],
            }),
          },
        })
      if (resource.startsWith('deployment/'))
        return JSON.stringify({
          metadata: { generation: 3 },
          status: {
            observedGeneration: state.observed,
            replicas: state.replicas,
            updatedReplicas: 1,
            readyReplicas: 1,
            availableReplicas: 1,
          },
          spec: {
            replicas: 1,
            template: {
              spec: {
                volumes: [{ name: 'registry', configMap: { name: 'astro-router-registry' } }],
                containers: [
                  {
                    name: 'relay',
                    ports: [{ name: 'base', hostPort: 8777, containerPort: 8777, protocol: 'UDP' }],
                  },
                ],
              },
            },
          },
        })
      if (resource.startsWith('configmap/'))
        return JSON.stringify({
          data: {
            'registry.json': JSON.stringify({
              servers: [
                {
                  server_id: 'base',
                  endpoint: wan + ':8777',
                  listener_port: 8777,
                  game_service_port: 8777,
                  ip_acl_path: state.managed ? 'managed' : undefined,
                  ip_acl_binding_id: state.managed ? '11111111-1111-4111-8111-111111111111' : undefined,
                },
              ],
            }),
          },
        })
      return JSON.stringify({ metadata: { uid: state.workload } })
    }
    if (command === 'ip') return '192.0.2.1 via ' + state.gateway + ' dev eth0 src ' + ip + ' uid 1000\n'
    if (state.unavailable) throw Error('timeout')
    if (args.includes('-a')) {
      state.writes.push('add')
      expect(args).toContain(address + '/root.xml')
      expect(args.slice(-6)).toEqual(['-a', ip, '8777', '8777', 'UDP', '0'])
      state.entry = state.badReadback ? 'manual' : args[args.indexOf('-e') + 1]
    }
    if (args.includes('-d')) {
      state.writes.push('delete')
      expect(args.slice(-3)).toEqual(['-d', '8777', 'UDP'])
      state.entry = ''
    }
    return `${state.extraRoot ? ' desc: ' + state.extraRoot + '\n' : ''} desc: ${address}/root.xml
Found valid IGD : ${state.control}
Local LAN ip address : ${ip}
ExternalIPAddress = ${state.wan}
 i protocol exPort->inAddr:inPort description remoteHost leaseTime
 0 UDP  8778->192.168.0.11:8778  'another' '' 0
${state.entry ? ` 1 UDP  8777->${state.target}:8777  '${state.entry}' '' 0\n` : ''}${state.footer}
`
  })
  const saved = () => connection(home, 'base', wan + ':8777')!
  const offer = (yes = true) => offerMapping(home, 'base', { run, confirm: async () => yes }, 'astroneer')
  const cleanup = (yes = true) => cleanupMapping(home, saved(), { run, confirm: async () => yes })
  return { state, run, offer, cleanup, saved }
}
function nativeRoute() {
  const fixture = gateway()
  const defaults = [{ dst: 'default', gateway: fixture.state.gateway, dev: 'enp3s0' }]
  const connected = [{ dst: '192.168.0.0/23', protocol: 'kernel', scope: 'link', prefsrc: ip }]
  const physical = { path: '/sys/devices/pci0000:00/0000:00:03.0' }
  function run(command: string, args: string[]) {
    if (command === 'readlink') return physical.path
    if (command === 'ip' && args.includes('default')) return JSON.stringify(defaults)
    if (command === 'ip' && args.includes('link')) return JSON.stringify(connected)
    return fixture.run(command, args).replace('dev eth0', 'dev enp3s0')
  }
  const read = () => gatewaySources(ip, wan, 8777, run)
  return { ...fixture, run, defaults, connected, physical, read }
}
it('derives the exact physical LAN prefix and checks the WAN at the selected IGD without changing it', () => {
  const f = nativeRoute()
  expect(f.read()).toEqual('192.168.0.9 198.51.100.7 192.168.0.0/23 enp3s0 192.168.0.1')
  expect(f.state.writes).toEqual([])
})
it('checks the manual LAN and WAN without miniupnpc and rejects route drift', () => {
  const f = nativeRoute()
  f.state.unavailable = true
  const read = () => gatewaySources(ip, wan, 8777, f.run, 'manual')
  expect(read()).toBe('192.168.0.9 198.51.100.7 192.168.0.0/23 enp3s0 192.168.0.1')
  expect(() => gatewaySources(ip, '100.64.0.1', 8777, f.run, 'manual')).toThrow()
  f.defaults[0].gateway = '192.168.0.2'
  expect(read).toThrow()
  expect(f.state.writes).toEqual([])
})
it('never manages manual mappings, even with a stale ownership record', async () => {
  const f = gateway()
  expect((await f.offer()).status).toBe('verified')
  f.run.mockClear()
  const path = join(home, 'setup/network.env')
  writeFileSync(path, readFileSync(path, 'utf8') + 'FORWARD_base=manual\n')
  expect((await f.offer()).status).toBe('manual')
  expect(f.saved().owned).toBe(false)
  retire()
  expect((await f.cleanup()).message).toContain('UDP 8777 → ' + ip + ':8777')
  expect(f.run).not.toHaveBeenCalled()
  expect(f.state.writes).toEqual(['add'])
})
const endOfTable = 'GetGenericPortMappingEntry() returned 713 (SpecifiedArrayIndexInvalid)'
it('uses the native Ubuntu kernel /22 with a DHCP gateway host route and a second IGD responder', () => {
  const f = nativeRoute()
  f.state.extraRoot = 'http://192.168.0.90:46825/rootDesc.xml'
  f.state.footer = endOfTable
  f.connected[0].dst = '192.168.0.0/22'
  f.connected.push({ dst: f.state.gateway, protocol: 'dhcp', scope: 'link', prefsrc: ip })
  expect(f.read()).toEqual('192.168.0.9 198.51.100.7 192.168.0.0/22 enp3s0 192.168.0.1')
  f.connected[1].dst = '192.168.0.2'
  expect(f.read).toThrow()
  expect(f.state.writes).toEqual([])
})
it('targets only the gateway root and verifies existing mappings before the 713 terminator', async () => {
  const { state, offer, cleanup } = gateway()
  state.extraRoot = 'http://192.168.0.90:46825/rootDesc.xml'
  state.footer = endOfTable
  state.entry = 'existing mapping'
  expect((await offer()).status).toBe('manual')
  expect(state.writes).toEqual([])
  state.entry = ''
  expect((await offer()).status).toBe('verified')
  retire()
  expect((await cleanup()).status).toBe('removed')
  expect(state.writes).toEqual(['add', 'delete'])
})
it('refuses ambiguous roots, unrelated control URLs and incomplete mapping tables before consent', async () => {
  for (const change of [
    { extraRoot: address + '/other.xml' },
    { control: 'http://192.168.0.90/control', extraRoot: 'http://192.168.0.90/root.xml' },
    { footer: endOfTable.replace('713', '714') },
    { footer: endOfTable + '\n 1 UDP 8777->192.168.0.11:8777  \'another\' \'\' 0' },
    { footer: 'invalid row\n' + endOfTable },
  ]) {
    const { state, run } = gateway()
    Object.assign(state, change)
    const confirm = vi.fn(async () => true)
    expect((await offerMapping(home, 'base', { run, confirm }, 'astroneer')).status).toBe('manual')
    expect(confirm).not.toHaveBeenCalled()
    expect(state.writes).toEqual([])
  }
})
it('rejects ambiguous, virtual and disconnected routes, stale LAN and WAN, and overbroad prefixes', () => {
  for (const change of [
    (f: ReturnType<typeof nativeRoute>) => f.defaults.push(f.defaults[0]),
    (f: ReturnType<typeof nativeRoute>) => (f.defaults[0].dev = 'tun0'),
    (f: ReturnType<typeof nativeRoute>) => (f.physical.path = '/sys/devices/virtual/net/tun0'),
    (f: ReturnType<typeof nativeRoute>) => (f.connected[0].prefsrc = '192.168.0.8'),
    (f: ReturnType<typeof nativeRoute>) => (f.connected[0].dst = '192.168.0.0/15'),
    (f: ReturnType<typeof nativeRoute>) => (f.connected[0].dst = '192.168.0.8/30'),
    (f: ReturnType<typeof nativeRoute>) => f.connected.push(f.connected[0]),
    (f: ReturnType<typeof nativeRoute>) => (f.state.wan = '198.51.100.8'),
    (f: ReturnType<typeof nativeRoute>) => (f.state.gateway = '192.168.0.2'),
  ]) {
    const f = nativeRoute()
    change(f)
    expect(f.read).toThrow()
    expect(f.state.writes).toEqual([])
  }
})
it.each(['unchanged', 'other source', 'new prefix', 'lost facts'])(
  'rechecks the bootstrap entries and route across UPnP consent with %s',
  async (change) => {
    const f = nativeRoute()
    f.state.managed = true
    const binding = '11111111-1111-4111-8111-111111111111'
    const path = join(home, 'setup/acl.env')
    writeFileSync(path, 'BINDING_base=' + binding + '\nSOURCES_base=' + f.read() + '\n', { mode: 0o600 })
    const check = async () => ({
      server_id: 'base',
      listener_port: 8777,
      binding_id: binding,
      desired_revision: 1,
      applied_revision: 1,
      status: 'applied',
      mode: 'allowlist',
      entries: [
        { entry_id: '22222222-2222-4222-8222-222222222222', cidr: wan + '/32', expires_at: null },
        {
          entry_id: '33333333-3333-4333-8333-333333333333',
          cidr: change === 'other source' ? '192.168.0.0/16' : '192.168.0.0/23',
          expires_at: null,
        },
      ],
    })
    const confirm = async () => {
      if (change === 'new prefix') f.connected[0].dst = '192.168.0.0/24'
      if (change === 'lost facts') rmSync(path)
      return true
    }
    const result = await offerMapping(home, 'base', { run: f.run, check, confirm }, 'astroneer')
    expect(result.status).toBe(change === 'unchanged' ? 'verified' : 'manual')
    expect(f.state.writes).toEqual(change === 'unchanged' ? ['add'] : [])
  },
)
it('rejects a changed policy during gateway consent even if the later revision is applied', async () => {
  const f = nativeRoute()
  f.state.managed = true
  const view = {
    server_id: 'base',
    listener_port: 8777,
    binding_id: '11111111-1111-4111-8111-111111111111',
    desired_revision: 1,
    applied_revision: 1,
    status: 'applied',
    mode: 'allowlist',
    entries: [],
  }
  const check = vi
    .fn(async () => view)
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ ...view, desired_revision: 2, applied_revision: 2, mode: 'open' })
  expect(
    (await offerMapping(home, 'base', { run: f.run, check, confirm: async () => true }, 'astroneer')).status,
  ).toBe('manual')
  expect(f.state.writes).toEqual([])
})
it('creates only with consent, verifies the exact rule, and never duplicates a mapping', async () => {
  const { state, offer, saved } = gateway()
  expect((await offer(false)).status).toBe('manual')
  expect(state.writes).toEqual([])
  expect((await offer()).status).toBe('verified')
  expect(saved()).toMatchObject({ server: 'base', lan: ip, port: 8777, owned: true })
  expect((await offer()).status).toBe('verified')
  expect(state.writes).toEqual(['add'])
  const file = join(home, 'gateway/base.json')
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ protocol: 'UDP', lease: 0 })
})
it('refuses an existing rule even if the LAN target agrees, and a race at consent', async () => {
  const { state, offer, run } = gateway()
  state.entry = 'manual'
  expect((await offer()).status).toBe('manual')
  state.entry = ''
  const result = await offerMapping(
    home,
    'base',
    {
      run,
      confirm: async () => {
        state.entry = 'racer'
        return true
      },
    },
    'astroneer',
  )
  expect(result.status).toBe('manual')
  expect(state.writes).toEqual([])
})
it('does no gateway discovery for server-only and Playit or malformed records', async () => {
  const { offer, run } = gateway()
  for (const mode of ['server', 'playit', 'unknown']) {
    network(mode)
    await expect(offer()).rejects.toThrow()
  }
  expect(run).not.toHaveBeenCalled()
})
it('preserves ownership through decline and verifies removal after retirement', async () => {
  const { offer, state, cleanup } = gateway()
  await offer()
  expect((await cleanup()).status).toBe('pending')
  retire()
  expect((await cleanup(false)).status).toBe('retained')
  expect((await cleanup()).status).toBe('removed')
  expect(state.writes).toEqual(['add', 'delete'])
})
it('retains changed mappings and handles confirmed absence', async () => {
  const { state, offer, cleanup } = gateway()
  await offer()
  retire()
  state.target = '192.168.0.20'
  expect((await cleanup()).status).toBe('pending')
  state.entry = ''
  expect((await cleanup()).status).toBe('absent')
  expect(state.writes).toEqual(['add'])
})
it('verifies the exact managed binding twice before opening its port', async () => {
  const { state, run } = gateway()
  state.managed = true
  const view = {
    server_id: 'base',
    listener_port: 8777,
    binding_id: '11111111-1111-4111-8111-111111111111',
    desired_revision: 9,
    applied_revision: 9,
    status: 'applied',
    mode: 'allowlist',
    entries: [],
  }
  const check = vi.fn(async () => view)
  const attempt = () => offerMapping(home, 'base', { run, check, confirm: async () => true }, 'astroneer')
  check.mockResolvedValueOnce({ ...view, listener_port: 8778 })
  expect((await attempt()).status).toBe('manual')
  check.mockResolvedValueOnce(view).mockResolvedValueOnce({ ...view, desired_revision: 10 })
  expect((await attempt()).status).toBe('manual')
  expect(state.writes).toEqual([])
  expect((await attempt()).status).toBe('verified')
  expect(check).toHaveBeenCalledTimes(5)
})
it('never exposes an unverified managed listener or a WSL gateway', async () => {
  const { offer, state, run } = gateway()
  state.managed = true
  expect((await offer()).status).toBe('manual')
  state.managed = false
  expect((await offerMapping(home, 'base', { run, confirm: async () => true }, 'astro-wsl')).status).toBe(
    'manual',
  )
  expect(run.mock.calls.filter(([file]) => file === 'upnpc')).toHaveLength(0)
})
it('waits for the relay rollout to complete before offering a rule', async () => {
  const { state, offer, run } = gateway()
  state.observed = 2
  expect((await offer()).status).toBe('manual')
  state.observed = 3
  state.replicas = 2
  expect((await offer()).status).toBe('manual')
  expect(run.mock.calls.filter(([file]) => file === 'upnpc')).toHaveLength(0)
})
it('requires the original workload and reserved port on cleanup retry', async () => {
  const { offer, state, run } = gateway()
  const retry = () => retryCleanup(home, 'base', { run, confirm: async () => true }, 'astroneer')
  await offer()
  retire()
  state.workload = 'another'
  expect(connection(home, 'base', wan + ':8777', state.workload)?.owned).toBe(false)
  await expect(retry()).rejects.toThrow()
  state.workload = 'base-1'
  writeFileSync(
    join(home, 'setup/servers.env'),
    'SERVER_COUNT=1\nSERVER_1_ID=another\nPORT_another=8777\nRETIRED_base=8777\n',
  )
  expect((await retry()).status).toBe('pending')
  expect(state.writes).toEqual(['add'])
  retire()
  expect((await retry()).status).toBe('removed')
})
it('refuses unreachable, rewritten, unknown and unverifiable gateways', async () => {
  const { state, offer, saved } = gateway()
  state.unavailable = true
  expect((await offer()).status).toBe('manual')
  state.unavailable = false
  state.wan = '100.64.0.7'
  expect((await offer()).status).toBe('manual')
  state.wan = wan
  state.gateway = '192.168.0.2'
  expect((await offer()).status).toBe('manual')
  state.gateway = '192.168.0.1'
  state.badReadback = true
  const result = await offer()
  expect(result.status).toBe('pending')
  expect(result.message).toContain(messages.gateway.pending)
  expect(result.message).not.toContain(messages.gateway.manual)
  expect(saved().owned).toBe(false)
  expect(state.writes).toEqual(['add'])
})
