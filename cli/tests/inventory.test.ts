import { describe, expect, it } from 'vitest'
import { inventory } from '../src/inventory/index.js'

const options = { context: 'lab' }
const router = 'astro-router'
const games = 'astro-servers'
const ns = (name: string) => ({ metadata: { name }, status: { phase: 'Active' } })
const readyNode = { metadata: { name: 'k3s' }, status: { conditions: [{ type: 'Ready', status: 'True' }] } }
const storage = { metadata: { name: 'local-path' }, provisioner: 'rancher.io/local-path' }
const baseline = {
  namespaces: [ns('default'), ns('kube-system'), ns('kube-public'), ns('kube-node-lease')],
  nodes: [readyNode],
  storageclasses: [storage],
}

function cluster(fixtures: Record<string, unknown[] | Error | string>) {
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    const name = args[args.indexOf('get') + 1]
    const response = fixtures[name] ?? []
    if (response instanceof Error) throw response
    return typeof response === 'string' ? response : JSON.stringify({ items: response })
  }
  return { calls, run }
}

describe('cluster inventory', () => {
  it('explains baseline namespaces, ports, trust boundaries and verification offline', async () => {
    const { calls, run } = cluster({})
    const result = await inventory('explain', {}, run)
    expect(calls).toHaveLength(0)
    expect(result.ok).toBe(true)
    expect(result.data).toMatchObject({ source: 'guide' })
    for (const term of [
      'astro-router',
      'astro-servers',
      'kube-node-lease',
      '8443',
      '8444',
      '8445',
      '9443',
      '8080',
      '8777',
      '18777',
      '18778',
      '1234',
      'TCP',
      'UDP',
      'RCON',
      'PVC',
      'Playit',
      'NetworkPolicy',
    ]) {
      expect(result.text).toContain(term)
    }
  })

  it('never falls back to the current context or treats untrusted options as flags', async () => {
    const { calls, run } = cluster({})
    for (const invalid of [
      {},
      { context: '   ' },
      { context: '--all' },
      { ...options, namespace: '../../other' },
    ]) {
      await expect(inventory('status', invalid, run)).rejects.toThrow()
    }
    expect(calls).toHaveLength(0)
  })

  it('lists empty and unknown namespaces with their actual phases without requesting workloads', async () => {
    const { calls, run } = cluster({
      namespaces: [
        ...baseline.namespaces,
        ns(games),
        ns(router),
        { metadata: { name: 'other' }, status: { phase: 'Terminating' } },
      ],
    })
    const result = await inventory('namespaces', options, run)
    expect(result.ok).toBe(true)
    expect(result.text).toMatch(/other.*Terminating/)
    expect(result.data).toMatchObject({
      source: 'observed',
      namespaces: expect.arrayContaining([
        expect.objectContaining({ name: 'other', phase: 'Terminating', description: expect.any(String) }),
      ]),
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual(expect.arrayContaining(['--context', 'lab', 'get', 'namespaces', '-o', 'json']))
  })

  it('distinguishes a working empty K3s from an installed game system', async () => {
    const { run } = cluster(baseline)
    expect((await inventory('doctor', options, run)).ok).toBe(true)
    const observed = await inventory('status', options, run)
    expect(observed.ok).toBe(true)
    expect(observed.text).toContain('not installed')
    const check = await inventory('verify', options, run)
    expect(check.ok).toBe(false)
    expect(check.text).toContain(games)
  })

  it('resolves a named UDP target from the matching scaled-down workload and shows external routing', async () => {
    const { run } = cluster({
      namespaces: [ns(router)],
      services: [
        {
          metadata: { name: 'slot-4-relay', namespace: router },
          spec: {
            type: 'LoadBalancer',
            selector: { app: 'relay' },
            clusterIP: '10.43.1.9',
            externalIPs: ['192.0.2.6'],
            ports: [{ name: 'game', protocol: 'UDP', port: 35770, nodePort: 31567, targetPort: 'slot' }],
          },
          status: { loadBalancer: { ingress: [{ hostname: 'lb.example.test' }] } },
        },
        { metadata: { name: 'internal', namespace: router }, spec: { clusterIP: 'None' } },
      ],
      deployments: ['relay', 'unrelated'].map((app, i) => ({
        metadata: { name: app, namespace: router },
        spec: {
          replicas: 0,
          template: {
            metadata: { labels: { app } },
            spec: {
              containers: [
                {
                  name: 'game',
                  ports: [
                    { name: 'slot', protocol: 'UDP', containerPort: 18777 + i },
                    { name: 'slot', protocol: 'TCP', containerPort: 4000 },
                  ],
                },
              ],
            },
          },
        },
      })),
      pods: [
        {
          metadata: { name: 'agent-0', namespace: router },
          spec: {
            containers: [
              {
                name: 'proxy',
                ports: [{ containerPort: 4001, hostPort: 4002, hostIP: '127.0.0.1' }],
              },
            ],
          },
        },
      ],
    })
    const result = await inventory('ports', options, run)
    expect(result.data).toMatchObject({
      services: expect.arrayContaining([
        expect.objectContaining({
          name: 'slot-4-relay',
          ports: [
            expect.objectContaining({
              protocol: 'UDP',
              port: 35770,
              targetPort: 'slot',
              targets: [18777],
              nodePort: 31567,
            }),
          ],
        }),
      ]),
    })
    for (const term of [
      '35770',
      '18777',
      '31567',
      'UDP',
      '10.43.1.9',
      '192.0.2.6',
      'lb.example.test',
      '127.0.0.1',
      '4002',
      'Headless',
    ]) {
      expect(result.text).toContain(term)
    }
  })

  it('keeps useful reads when RBAC denies one resource, never dumping private fields or kubectl errors', async () => {
    const { calls, run } = cluster({
      namespaces: [ns(router)],
      services: [
        {
          metadata: { namespace: router, name: 'astro-api', annotations: { token: 'LEAK' } },
          spec: { ports: [{ port: 8080 }] },
        },
      ],
      pods: [
        {
          metadata: { namespace: router, name: 'server' },
          spec: { containers: [{ name: 'api', env: [{ name: 'key', value: 'LEAK' }] }] },
        },
      ],
      deployments: new Error('Forbidden LEAK'),
      networkpolicies: 'not JSON LEAK',
    })
    const result = await inventory('status', options, run)
    expect(result.ok).toBe(false)
    expect(result.text).toContain('astro-api')
    expect(result.text).toMatch(/deployments.*RBAC/)
    expect(result.text).toContain('networkpolicies')
    expect(JSON.stringify(result)).not.toContain('LEAK')
    for (const call of calls) {
      expect(call).toEqual(expect.arrayContaining(['get', '--context', 'lab', '-o', 'json']))
      expect(call.join(' ')).not.toMatch(/secrets?|configmaps?|apply|delete|patch/i)
    }
  })

  it('filters at the API boundary for namespace-only access and flags internal Ingress backends', async () => {
    const { calls, run } = cluster({
      ingresses: [
        {
          metadata: { name: 'dangerous', namespace: games },
          spec: {
            ingressClassName: 'traefik',
            tls: [{ hosts: ['astro.example.test'], secretName: 'LEAK' }],
            rules: [
              {
                host: 'astro.example.test',
                http: {
                  paths: [
                    {
                      path: '/checker',
                      backend: {
                        service: { name: 'factory-checker', port: { name: 'management' } },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    })
    const result = await inventory('ports', { ...options, namespace: games }, run)
    expect(result.text).toContain('astro.example.test/checker')
    expect(result.text).toContain('factory-checker')
    expect(result.text).toContain('management')
    expect(result.text).toContain('Risk')
    expect(JSON.stringify(result)).not.toContain('LEAK')
    for (const call of calls) {
      expect(call).toEqual(expect.arrayContaining(['--namespace', games]))
      expect(call).not.toContain('--all-namespaces')
    }
  })

  it('fails verification on externally reachable internal ports, unready workloads and lost claims', async () => {
    const { run } = cluster({
      ...baseline,
      namespaces: [ns(router), ns(games)],
      services: [
        {
          metadata: { name: 'factory-checker', namespace: games },
          spec: { type: 'NodePort', ports: [{ port: 8444, nodePort: 31001 }] },
        },
      ],
      statefulsets: [
        {
          metadata: { name: 'factory', namespace: games },
          spec: { replicas: 1 },
          status: { readyReplicas: 0 },
        },
      ],
      persistentvolumeclaims: [
        {
          metadata: { name: 'saved-factory-0', namespace: games },
          spec: { storageClassName: 'local-path' },
          status: { phase: 'Lost' },
        },
      ],
    })
    const result = await inventory('verify', options, run)
    expect(result.ok).toBe(false)
    for (const term of ['factory-checker', '31001', 'Risk', 'saved-factory-0', 'Lost', 'local-path', '0/1']) {
      expect(result.text).toContain(term)
    }
  })

  it('checks service and storage declarations even before the first game Pod or PVC exists', async () => {
    const deny = {
      metadata: { name: 'default-deny-ingress', namespace: games },
      spec: { podSelector: {}, policyTypes: ['Ingress'] },
    }
    const metadata = { name: 'factory', namespace: games }
    const retention = { whenDeleted: 'Retain', whenScaled: 'Retain' }
    const spec = {
      replicas: 0,
      persistentVolumeClaimRetentionPolicy: retention,
      volumeClaimTemplates: [{ metadata: { name: 'saved' }, spec: { storageClassName: 'local-path' } }],
      template: {
        metadata: { labels: { app: 'factory' } },
        spec: {
          containers: [
            { name: 'game', ports: [{ name: 'game', containerPort: 8777, protocol: 'UDP' }] },
            {
              name: 'checker',
              ports: [
                { name: 'health', containerPort: 8443 },
                { name: 'management', containerPort: 8444 },
              ],
            },
          ],
        },
      },
    }
    const checker = {
      metadata: { ...metadata, name: 'factory-checker' },
      spec: {
        selector: { app: 'factory' },
        ports: [
          { port: 8443, targetPort: 'health' },
          { port: 8444, targetPort: 'management' },
        ],
      },
    }
    const game = {
      metadata: { ...metadata, name: 'factory-game' },
      spec: { selector: { app: 'factory' }, ports: [{ port: 8777, protocol: 'UDP', targetPort: 'game' }] },
    }
    const { run } = cluster({
      ...baseline,
      namespaces: [ns(router), ns(games)],
      networkpolicies: [deny],
      services: [checker, game],
      statefulsets: [{ metadata, spec }],
    })
    const result = await inventory('verify', options, run)
    expect(result.ok).toBe(true)
    expect(result.text).toContain('Retain')
    for (const [index, wrong] of [
      [0, 'management'],
      [1, 'health'],
    ] as const) {
      const entry = checker.spec.ports[index]
      const original = entry.targetPort
      entry.targetPort = wrong
      expect((await inventory('verify', options, run)).ok).toBe(false)
      entry.targetPort = original
    }
    game.spec.ports[0].port = 8778
    expect((await inventory('verify', options, run)).ok).toBe(false)
    game.spec.ports[0].port = 8777
    game.spec.selector.app = 'second'
    game.spec.ports[0].targetPort = 'game'
    const other = {
      metadata: { ...metadata, name: 'second' },
      spec: { ...spec, template: { ...spec.template, metadata: { labels: { app: 'second' } } } },
    }
    const crossed = await inventory(
      'verify',
      options,
      cluster({
        ...baseline,
        namespaces: [ns(router), ns(games)],
        networkpolicies: [deny],
        services: [checker, game],
        statefulsets: [{ metadata, spec }, other],
      }).run,
    )
    expect(crossed.data).toMatchObject({
      findings: expect.arrayContaining([expect.stringMatching(/factory-game/)]),
    })
    game.spec.selector.app = 'factory'
    retention.whenDeleted = 'Delete'
    game.spec.ports[0].targetPort = 'wrong'
    const drift = await inventory('verify', options, run)
    expect(drift.ok).toBe(false)
    expect(drift.data).toMatchObject({
      findings: expect.arrayContaining([
        expect.stringMatching(/factory.*Retain/),
        expect.stringMatching(/factory-game.*targetPort/),
      ]),
    })
  })

  const address = 'Get "https://127.0.0.1:6443/api?timeout=10s": '
  it.each([
    ['error: context "nope" does not exist', /lookup failed/],
    ['error: context "timeout-lab" does not exist', /lookup failed/],
    [address + 'dial tcp 127.0.0.1:6443: connect: connection refused', /lookup failed/],
    [address + 'dial tcp: lookup nohost.invalid: no such host', /lookup failed/],
    [address + 'net/http: request canceled (Client.Timeout exceeded while awaiting headers)', /timed out/],
    ['Unable to connect to the server: context deadline exceeded', /timed out/],
    ['Unable to connect to the server: net/http: TLS handshake timeout', /timed out/],
    ['Error from server (Forbidden): nodes is forbidden', /RBAC/],
    ['error: You must be logged in to the server (Unauthorized)', /authentication failed/],
  ])('explains a failed lookup from what kubectl wrote: %s', async (stderr, reason) => {
    // Node.js puts the command line, which includes --request-timeout, in the message.
    const run = async (args: string[]) => {
      throw Object.assign(Error(`Command failed: kubectl ${args.join(' ')}\n${stderr}`), {
        code: 1,
        killed: false,
        stderr: stderr + '\n',
      })
    }
    const { data, ok } = await inventory('namespaces', { context: 'nope' }, run)
    expect(ok).toBe(false)
    expect(data).toMatchObject({ errors: [expect.stringMatching(reason)] })
  })

  it('reports an absent retention policy without a translated value', async () => {
    const claim = { metadata: { name: 'saved' }, spec: { storageClassName: 'local-path' } }
    const factory = {
      metadata: { namespace: games, name: 'factory' },
      spec: { replicas: 0, template: {}, volumeClaimTemplates: [claim] },
    }
    const { run } = cluster({ ...baseline, namespaces: [ns(router), ns(games)], statefulsets: [factory] })
    const result = await inventory('status', options, run)
    expect(result.data).toMatchObject({
      workloads: [{ name: 'factory', claims: [{ name: 'saved', whenDeleted: '', whenScaled: '' }] }],
    })
    expect(result.text).toContain('when scaled not set  when deleted not set')
  })

  it('does not claim a successful installation check outside Astroneer namespaces', async () => {
    const { run } = cluster({})
    const result = await inventory('verify', { ...options, namespace: 'other' }, run)
    expect(result.ok).toBe(false)
  })
})
