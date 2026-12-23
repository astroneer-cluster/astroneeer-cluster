import { explain, games, limits, namespaceRole, router } from './guide.js'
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
    ...data.nodes.map((n) => `Node ${n.name}  ${n.ready ? 'Ready' : '준비되지 않음'}  ${n.version}`),
    ...data.storageClasses.map((sc) => `StorageClass ${sc.name}  ${sc.provisioner}  ${sc.reclaimPolicy}`),
    ...data.claims.map((p) => `PVC ${p.namespace}/${p.name}  ${p.storageClass}  ${p.phase}  ${p.size}`),
    ...data.policies.map(
      (p) =>
        `NetworkPolicy ${p.namespace}/${p.name}${p.defaultDenyIngress ? '  기본 인바운드 차단 정책' : ''}`,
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
  if (snapshot.known('nodes') && !infra.nodes.length) problems.push('노드가 없습니다.')
  for (const n of infra.nodes) if (!n.ready) problems.push(`노드 ${n.name}의 Ready 상태를 확인하세요.`)
  if (snapshot.known('storageclasses') && !infra.storageClasses.length) {
    problems.push('StorageClass가 없습니다. 월드 저장소를 먼저 준비하세요.')
  }
  for (const pvc of infra.claims) {
    if (pvc.namespace === games && pvc.phase !== 'Bound') {
      problems.push(`${games}/${pvc.name} PVC 바인딩을 확인하세요. (${pvc.phase})`)
    }
  }
  for (const w of net.workloads) {
    if (
      [router, games, 'kube-system'].includes(w.namespace) &&
      w.ready < w.desired &&
      w.phase !== 'Succeeded'
    ) {
      problems.push(`${w.namespace}/${w.name} 준비되지 않음  ${w.ready}/${w.desired}`)
    }
  }
  if (mode === 'verify') {
    if (namespace && ![games, router].includes(namespace)) {
      problems.push('설치 검증에는 astro-servers 또는 astro-router를 지정하거나 전체를 조회하세요.')
    }
    for (const w of net.workloads.filter((w) => w.kind === 'StatefulSet' && w.namespace === games)) {
      const claim = w.claims.find((c) => c.name === 'saved')
      if (claim?.whenScaled !== 'Retain' || claim.whenDeleted !== 'Retain') {
        problems.push(`${games}/${w.name} saved PVC의 축소·삭제 보존 정책을 Retain으로 확인하세요.`)
      }
      if (
        claim &&
        snapshot.known('storageclasses') &&
        !infra.storageClasses.some((sc) => sc.name === claim.storageClass)
      ) {
        problems.push(`${games}/${w.name} StorageClass ${claim.storageClass}를 확인할 수 없습니다.`)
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
            problems.push(`${games}/${name} Service와 게임 워크로드의 targetPort 연결을 확인하세요.`)
          }
        }
      }
    }
    for (const target of [games, router]) {
      if (namespace && namespace !== target) continue
      if (snapshot.known('namespaces') && !snapshot.list('namespaces').some((n) => id(n).name === target)) {
        problems.push(`${target} 네임스페이스가 없습니다. 배포 오버레이를 확인하세요.`)
        continue
      }
      if (
        target === games &&
        snapshot.known('statefulsets') &&
        !net.workloads.some((w) => w.namespace === target && w.kind === 'StatefulSet')
      ) {
        problems.push(`${target}에 게임 StatefulSet이 없습니다.`)
      }
      if (target === router && namespace === router && !net.workloads.some((w) => w.namespace === router)) {
        problems.push(`${router} 워크로드가 없습니다. 기본 구성만 설치했다면 전체 네임스페이스로 검증하세요.`)
      }
      if (
        (target === games || net.workloads.some((w) => w.namespace === router && w.name === 'astro-api')) &&
        snapshot.known('networkpolicies') &&
        !infra.policies.some((p) => p.namespace === target && p.defaultDenyIngress)
      ) {
        problems.push(`${target}에 기본 인바운드 차단 정책이 없습니다.`)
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
  const header = `K3s 실제 조회  ${context}  ${namespace ?? '전체 네임스페이스'}`
  const lines = [header, ...namespaces.map((ns) => `${ns.name}  ${ns.phase}  ${ns.description}`)]
  const common = { source: 'observed', mode, context, namespace, errors: snapshot.errors }
  if (mode === 'namespaces') {
    if (!namespaces.length && snapshot.known('namespaces')) lines.push('일치하는 네임스페이스가 없습니다.')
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
  if (empty) lines.push('Astroneer 미설치  astro-router와 astro-servers가 없습니다.')
  if (!portsOnly) lines.push(...renderInfrastructure(infra))
  const details = renderNetwork(net, portsOnly)
  lines.push(...details)
  if (portsOnly && !details.length && !snapshot.errors.length) lines.push('선언된 포트와 서비스가 없습니다.')
  if (snapshot.errors.length) lines.push('\n일부 조회 실패', ...snapshot.errors)
  if (findings.length) lines.push('\n점검 필요', ...findings)
  const ok = !snapshot.errors.length && !findings.length
  if (ok && (mode === 'doctor' || mode === 'verify')) lines.push('조회한 항목의 기본 점검 통과')
  lines.push('', ...limits)
  return {
    data: { ...common, ...(portsOnly ? {} : { namespaces, ...infra }), ...net, findings, limits, ok },
    text: lines.join('\n'),
    ok,
  }
}
