import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { Command } from 'commander'
import { assets } from '../assets.js'

const ns = 'astro-servers',
  claimName = 'saved-hold-probe-0'
const fixture = (kind: string) => join(assets, 'deploy/k3s/fixtures/world-reattachment-' + kind + '.yaml')
const denial = (text: string) =>
  text.includes('astro-world-reattachment-hold') &&
  text.includes('world reattachment is held without an approved storage authority')
async function until(check: () => boolean, failure: string) {
  const deadline = performance.now() + 30000
  while (!check()) {
    if (performance.now() >= deadline) throw Error(failure)
    await delay(1000)
  }
}

export async function main(argv: string[]) {
  const { context } = new Command()
    .name('verify-world-reattachment-hold')
    .description('Exercise Pod admission on a disposable k3d cluster and leave it held for inspection.')
    .requiredOption('--context <name>')
    .parse(argv, { from: 'user' })
    .opts<{ context: string }>()
  if (!/^k3d-astroneer-exclusion-[a-z0-9-]+$/.test(context))
    throw Error('Use a fresh k3d-astroneer-exclusion-* test context')
  function run(...args: string[]) {
    const result = spawnSync('kubectl', ['--context', context, '--request-timeout=15s', ...args], {
      encoding: 'utf8',
      timeout: 140000,
      windowsHide: true,
    })
    if (result.status !== 0) throw Error('Test cluster ' + args[0] + ' failed')
    return result.stdout
  }
  const get = (...args: string[]) => JSON.parse(run('get', ...args, '-n', ns, '-o', 'json'))
  function denied(pod: unknown) {
    const result = spawnSync(
      'kubectl',
      ['--context', context, '--request-timeout=15s', 'create', '--dry-run=server', '-f', '-'],
      { input: JSON.stringify(pod), encoding: 'utf8', timeout: 20000, windowsHide: true },
    )
    if (result.status === 0) return false
    if (!result.status || !denial(result.stderr)) throw Error('Unexpected admission error')
    return true
  }
  const nodes = JSON.parse(run('get', 'nodes', '-o', 'json')).items
  const nodeName = context + '-server-0'
  if (nodes.length !== 1 || nodes[0].metadata.name !== nodeName)
    throw Error('Expected the disposable cluster single k3d server node')
  // Never reuse a namespace with a previous test's retained claims.
  run('create', 'namespace', ns)
  run('create', '-f', fixture('writer'))
  run('rollout', 'status', 'statefulset/hold-probe', '-n', ns, '--timeout=120s')
  const original = get('statefulset', 'hold-probe'),
    uid = original.metadata.uid
  const writer = get('pod', 'hold-probe-0'),
    claim = get('pvc', claimName)
  const claimUid = claim.metadata.uid
  if (!uid || !claimUid || claim.status.phase !== 'Bound' || claim.spec.storageClassName !== 'local-path')
    throw Error('Expected a bound local-path test claim')
  console.log('Ready writer ' + writer.metadata.uid + ' with PVC ' + claimUid)
  const manual: any = {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { namespace: ns, name: 'manual-probe' },
    spec: {
      containers: [
        {
          name: 'probe',
          image: writer.spec.containers[0].image,
          volumeMounts: [{ name: 'saved', mountPath: '/saved' }],
        },
      ],
      volumes: [{ name: 'saved', persistentVolumeClaim: { claimName } }],
    },
  }
  if (denied(manual)) throw Error('Baseline unexpectedly held before policy installation')
  console.log('Baseline manual PVC dry run admitted')
  run('create', '-f', fixture('hold'))
  await until(() => denied(manual), 'Manual PVC dry run still admitted after policy installation')
  manual.metadata.annotations = { 'astroneer-cluster.github.io/fenced': 'true' }
  manual.spec.nodeName = nodeName
  manual.spec.volumes[0].persistentVolumeClaim.readOnly = true
  if (!denied(manual)) throw Error('Pinned Pod with a forged annotation bypassed the hold')
  manual.metadata.namespace = 'default'
  if (denied(manual)) throw Error('Unrelated namespace was held')
  manual.metadata.namespace = ns
  const template = { spec: original.spec.volumeClaimTemplates[0].spec }
  manual.spec.volumes = [{ name: 'saved', ephemeral: { volumeClaimTemplate: template } }]
  if (!denied(manual)) throw Error('Generic ephemeral claim bypassed the hold')
  manual.spec.volumes = [{ name: 'saved', emptyDir: {} }]
  if (denied(manual)) throw Error('Claim-free Pod was held')
  console.log('Manual, pinned, ephemeral, namespace and claim-free checks passed')
  run('delete', 'pod', 'hold-probe-0', '-n', ns, '--timeout=45s')
  await until(
    () =>
      get('events', '--field-selector', 'involvedObject.uid=' + uid + ',reason=FailedCreate').items.some(
        (e: any) => denial(e.message),
      ),
    'Missing matching StatefulSet FailedCreate event',
  )
  const current = get('statefulset', 'hold-probe')
  if (current.metadata.uid !== uid || current.spec.replicas !== 1)
    throw Error('StatefulSet identity or desired replicas changed')
  const retained = get('pvc', claimName)
  if (retained.metadata.uid !== claimUid || retained.status.phase !== 'Bound')
    throw Error('Original claim was replaced or unbound')
  if (get('pods').items.length) throw Error('Unexpected Pod present after replacement denial')
  console.log('StatefulSet FailedCreate confirmed at replicas=1, no Pod, original PVC ' + claimUid + ' bound')
}
