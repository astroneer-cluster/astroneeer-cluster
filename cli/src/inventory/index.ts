import { explain, games, limits, namespaceRole, router } from './guide.js'
import { messages } from '../messages/index.js'
import { installedImages } from '../updates.js'
import { exposureRisks, network, renderNetwork } from './network.js'
import { collect, id, object, rows, runKubectl, str, type Run, type Snapshot } from './query.js'

function infrastructure(snapshot: Snapshot) {
  const nodes = snapshot.list('nodes').map((node) => ({
    name: id(node).name,
    ready: rows(object(node.status).conditions).some((c) => c.type === 'Ready' && c.status === 'True'),
    version: str(object(object(node.status).nodeInfo).kubeletVersion),
  }))
  const storageClasses = snapshot.list('storageclasses').map((sc) => ({
    name: id(sc).name,
    provisioner: str(sc.provisioner),
    reclaimPolicy: str(sc.reclaimPolicy),
  }))
  const claims = snapshot.list('persistentvolumeclaims').map((pvc) => ({
    ...id(pvc),
    storageClass: str(object(pvc.spec).storageClassName),
    phase: str(object(pvc.status).phase, 'Unknown'),
    size: str(object(object(pvc.status).capacity).storage),
  }))
  const policies = snapshot.list('networkpolicies').map((p) => {
    const spec = object(p.spec)
    return {
      ...id(p),
      defaultDenyIngress:
        Object.keys(object(spec.podSelector)).length === 0 &&
        (!spec.policyTypes || (Array.isArray(spec.policyTypes) && spec.policyTypes.includes('Ingress'))) &&
        rows(spec.ingress).length === 0,
    }
  })
  return { nodes, storageClasses, claims, policies }
}

function renderInfrastructure(data: ReturnType<typeof infrastructure>) {
  return [
    ...data.nodes.map(
      (n) => `Node ${n.name}  ${n.ready ? 'Ready' : messages.inventory.notReady}  ${n.version}`,
    ),
    ...data.storageClasses.map((sc) => `StorageClass ${sc.name}  ${sc.provisioner}  ${sc.reclaimPolicy}`),
    ...data.claims.map((p) => `PVC ${p.namespace}/${p.name}  ${p.storageClass}  ${p.phase}  ${p.size}`),
    ...data.policies.map(
      (p) =>
        `NetworkPolicy ${p.namespace}/${p.name}${p.defaultDenyIngress ? '  ' + messages.inventory.denyIngress : ''}`,
    ),
  ]
}

function diagnostics(
  snapshot: Snapshot,
  mode: string,
  namespace: string | undefined,
  infra: ReturnType<typeof infrastructure>,
  net: ReturnType<typeof network>,
) {
  const problems = exposureRisks(net)
  if (mode !== 'doctor' && mode !== 'verify') return problems
  if (snapshot.known('nodes') && !infra.nodes.length) problems.push(messages.inventory.noNodes)
  for (const n of infra.nodes) if (!n.ready) problems.push(messages.inventory.node(n.name))
  if (snapshot.known('storageclasses') && !infra.storageClasses.length) {
    problems.push(messages.inventory.noStorageClass)
  }
  for (const pvc of infra.claims) {
    if (pvc.namespace === games && pvc.phase !== 'Bound') {
      problems.push(messages.inventory.claim(games + '/' + pvc.name, pvc.phase))
    }
  }
  for (const w of net.workloads) {
    if (
      [router, games, 'kube-system'].includes(w.namespace) &&
      w.ready < w.desired &&
      w.phase !== 'Succeeded'
    ) {
      problems.push(messages.inventory.workload(w.namespace + '/' + w.name, w.ready + '/' + w.desired))
    }
  }
  if (mode === 'verify') {
    if (namespace && ![games, router].includes(namespace)) {
      problems.push(messages.inventory.scope)
    }
    for (const w of net.workloads.filter((w) => w.kind === 'StatefulSet' && w.namespace === games)) {
      const claim = w.claims.find((c) => c.name === 'saved')
      if (claim?.whenScaled !== 'Retain' || claim.whenDeleted !== 'Retain') {
        problems.push(messages.inventory.retention(games + '/' + w.name))
      }
      if (
        claim &&
        snapshot.known('storageclasses') &&
        !infra.storageClasses.some((sc) => sc.name === claim.storageClass)
      ) {
        problems.push(messages.inventory.storageClass(games + '/' + w.name, claim.storageClass))
      }
      if (snapshot.known('services')) {
        for (const role of ['game', 'checker']) {
          const name = w.name + '-' + role
          const service = net.services.find((s) => s.namespace === games && s.name === name)
          const expected = w.ports.filter(
            (p) =>
              p.container === role &&
              (role === 'game'
                ? p.protocol === 'UDP' && p.name === 'game'
                : p.protocol === 'TCP' && (p.containerPort === 8443 || p.containerPort === 8444)),
          )
          const portsMatch =
            expected.length > 0 &&
            (role === 'game' || expected.some((p) => p.containerPort === 8443)) &&
            service?.ports.length === expected.length &&
            expected.every((target) =>
              service.ports.some(
                (p) =>
                  p.port === target.containerPort &&
                  p.protocol === target.protocol &&
                  p.targets.length === 1 &&
                  p.targets[0] === target.containerPort,
              ),
            )
          const correct =
            service?.selected.includes('StatefulSet/' + w.name) &&
            service.selected.every(
              (item) => item === 'StatefulSet/' + w.name || item === 'Pod/' + w.name + '-0',
            )
          if (!correct || !portsMatch) {
            problems.push(messages.inventory.service(games + '/' + name))
          }
        }
      }
    }
    for (const target of [games, router]) {
      if (namespace && namespace !== target) continue
      if (snapshot.known('namespaces') && !snapshot.list('namespaces').some((n) => id(n).name === target)) {
        problems.push(messages.inventory.noNamespace(target))
        continue
      }
      if (
        target === games &&
        snapshot.known('statefulsets') &&
        !net.workloads.some((w) => w.namespace === target && w.kind === 'StatefulSet')
      ) {
        problems.push(messages.inventory.noGames(target))
      }
      if (target === router && namespace === router && !net.workloads.some((w) => w.namespace === router)) {
        problems.push(messages.inventory.noWorkloads(router))
      }
      if (
        (target === games || net.workloads.some((w) => w.namespace === router && w.name === 'astro-api')) &&
        snapshot.known('networkpolicies') &&
        !infra.policies.some((p) => p.namespace === target && p.defaultDenyIngress)
      ) {
        problems.push(messages.inventory.noPolicy(target))
      }
    }
  }
  return problems
}

export async function inventory(
  mode: string,
  options: { context?: string; namespace?: string },
  run: Run = runKubectl,
) {
  if (mode === 'explain') return explain()
  const { context = '', namespace } = options
  const snapshot = await collect(mode, context, namespace, run)
  const namespaces = snapshot.list('namespaces').map((ns) => ({
    name: id(ns).name,
    phase: str(object(ns.status).phase, 'Unknown'),
    description: namespaceRole(id(ns).name),
  }))
  const header = messages.inventory.header(context, namespace ?? messages.inventory.allNamespaces)
  const lines = [header, ...namespaces.map((ns) => `${ns.name}  ${ns.phase}  ${ns.description}`)]
  const common = { source: 'observed', mode, context, namespace, errors: snapshot.errors }
  if (mode === 'namespaces') {
    if (!namespaces.length && snapshot.known('namespaces')) lines.push(messages.inventory.noMatch)
    return {
      data: { ...common, namespaces },
      text: [...lines, ...snapshot.errors].join('\n'),
      ok: !snapshot.errors.length && (!namespace || namespaces.length > 0),
    }
  }

  const portsOnly = mode === 'ports'
  const infra = infrastructure(snapshot),
    net = network(snapshot)
  const findings = diagnostics(snapshot, mode, namespace, infra, net)
  const empty = snapshot.known('namespaces') && !namespaces.some((ns) => [games, router].includes(ns.name))
  if (empty) lines.push(messages.inventory.notInstalled)
  if (!portsOnly) lines.push(...renderInfrastructure(infra))
  const details = renderNetwork(net, portsOnly)
  lines.push(...details)
  if (portsOnly && !details.length && !snapshot.errors.length) lines.push(messages.inventory.noPorts)
  if (snapshot.errors.length) lines.push('\n' + messages.inventory.partial, ...snapshot.errors)
  if (findings.length) lines.push('\n' + messages.inventory.findings, ...findings)
  const ok = !snapshot.errors.length && !findings.length
  if (ok && (mode === 'doctor' || mode === 'verify')) lines.push(messages.inventory.passed)
  lines.push('', ...limits)
  return {
    data: { ...common, ...(portsOnly ? {} : { namespaces, ...infra }), ...net, findings, limits, ok },
    images: mode === 'status' ? installedImages(snapshot) : [],
    text: lines.join('\n'),
    ok,
  }
}
