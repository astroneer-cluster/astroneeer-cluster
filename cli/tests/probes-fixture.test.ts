import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { assets } from '../src/assets.js'
import { proof, UID_LABEL, REGISTRATION, forwardedIngress } from '../src/exercises/verify-provisioning.js'

function fixture(name: string) {
  return readFileSync(join(assets, 'scripts/k3s/fixtures', name + '.json'), 'utf8')
}

// Use a real subprocess to exercise command arguments and kubectl JSON decoding without a context.
test('only an exactly bound route, game, Pod and PVC produce success evidence', () => {
  const { registration, gamePodUids, claimUid } = JSON.parse(fixture('first-start'))
  const name = registration.metadata.name
  const uid = registration.metadata.uid
  const claimName = 'saved-' + name + '-0'
  const selector = UID_LABEL + '=' + uid
  const port = 35769
  registration.status.state = 'succeeded'
  const operation = {
    state: 'succeeded',
    stage: 'start_server',
    endpoint: { ipv4: '192.0.2.3', port },
    operation_id: registration.spec.operationId,
  }
  const claim = {
    metadata: { name: claimName, uid: claimUid, labels: { [UID_LABEL]: uid } },
    status: { phase: 'Bound' },
  }
  const pod = {
    kind: 'Pod',
    metadata: { uid: gamePodUids[0] },
    spec: {
      volumes: [{ persistentVolumeClaim: { claimName } }],
      containers: [{ ports: [{ name: 'game', protocol: 'UDP', containerPort: port }] }],
    },
  }
  const values = {
    [REGISTRATION + '/' + name]: registration,
    'configmap/astro-route-reservations': { data: { 'reservations.json': fixture('reservations-v2') } },
    ['service/' + name + '-game']: { spec: { ports: [{ port, targetPort: 'game', protocol: 'UDP' }] } },
    ['pvc/' + claimName]: claim,
    ['statefulset/' + name]: { metadata: { uid: 'sts-uid' }, spec: { replicas: 1 } },
    [selector]: { items: [pod] },
  }
  const command = [
    process.execPath,
    '-e',
    [
      'const args=process.argv.slice(1), data=JSON.parse(args.shift())',
      "if(args[0]!=='--request-timeout=20s'||args[1]!=='-n'||args[2]!=='astro-servers'||args[3]!=='get')process.exit(1)",
      "const key=args[5]==='-l'?args[6]:args[4]",
      'if(!Object.hasOwn(data,key))process.exit(1)',
      'process.stdout.write(JSON.stringify(data[key]))',
    ].join('\n'),
    '--',
  ]
  const evidence = () => proof([...command, JSON.stringify(values)], name, operation, ['slot-03'])
  expect(evidence()).toMatchObject({
    pod_uid: gamePodUids[0],
    pvc_uid: claimUid,
    slot: 'slot-03',
    statefulset_uid: 'sts-uid',
  })
  claim.metadata.labels[UID_LABEL] = 'other'
  expect(evidence).toThrow(/bound claim/)
  claim.metadata.labels[UID_LABEL] = uid
  pod.metadata.uid = undefined
  expect(evidence).toThrow(/Pod UID/)
}, 20000)

test('isolated ingress parses only an ephemeral loopback forward and terminates the child', async () => {
  const command = (message: string) => [
    process.execPath,
    '-e',
    'console.log(process.argv[1]);setInterval(()=>{},5000)',
    '--',
    message,
  ]
  expect(
    await forwardedIngress(command('Forwarding from 127.0.0.1:12345 -> 443'), async (port) => port),
  ).toBe(12345)
  await expect(
    forwardedIngress(command('Forwarding from 0.0.0.0:12345 -> 443'), async (port) => port),
  ).rejects.toThrow(/forwarding failed/)
})
