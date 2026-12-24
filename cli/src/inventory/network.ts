import { games, router } from './guide.js'
import { messages } from '../messages/index.js'
import { id, object, rows, str, type Fields, type Snapshot } from './query.js'

function strings(value: unknown) {
  return Array.isArray(value) ? value.map((v) => str(v)).filter(Boolean) : []
}

function port(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535
    ? value
    : undefined
}

function addresses(status: unknown) {
  return rows(object(object(status).loadBalancer).ingress).flatMap((entry) =>
    [str(entry.ip), str(entry.hostname)].filter(Boolean),
  )
}

function workload(item: Fields, kind: string) {
  const spec = object(item.spec),
    status = object(item.status)
  const pod = kind === 'Pod' ? item : object(spec.template)
  const template = object(pod.spec)
  const desired = kind === 'DaemonSet' ? status.desiredNumberScheduled : spec.replicas
  const count = kind === 'DaemonSet' ? status.numberReady : status.readyReplicas
  const podReady = rows(status.conditions).some((c) => c.type === 'Ready' && c.status === 'True')
  const containers = [...rows(template.containers), ...rows(template.initContainers)]
  const ports = containers.flatMap((container) =>
    rows(container.ports).map((p) => ({
      container: str(container.name),
      name: str(p.name),
      protocol: str(p.protocol, 'TCP'),
      containerPort: port(p.containerPort),
      hostPort: port(p.hostPort),
      hostIP: str(p.hostIP),
    })),
  )
  const labels = object(object(pod.metadata).labels)
  const policy = object(spec.persistentVolumeClaimRetentionPolicy)
  const claims = rows(spec.volumeClaimTemplates).map((c) => ({
    name: id(c).name,
    storageClass: str(object(c.spec).storageClassName),
    whenDeleted: str(policy.whenDeleted),
    whenScaled: str(policy.whenScaled),
  }))
  const report = {
    ...id(item),
    kind,
    claims,
    phase: str(status.phase),
    desired: kind === 'Pod' ? 1 : typeof desired === 'number' ? desired : 1,
    ready: kind === 'Pod' ? Number(podReady) : typeof count === 'number' ? count : 0,
    hostNetwork: template.hostNetwork === true,
    ports,
  }
  return { labels, report }
}

type Candidate = ReturnType<typeof workload>

function select(workloads: Candidate[], namespace: string, selector: unknown) {
  const keys = Object.entries(object(selector))
  if (!keys.length) return []
  return workloads.filter(
    ({ labels, report }) => namespace === report.namespace && keys.every(([k, v]) => labels[k] === v),
  )
}

const purpose = messages.network
function describePort(namespace: string, name: string, protocol: string, value?: number) {
  if (namespace === 'default' && name === 'kubernetes') return purpose.kubernetes
  if (namespace === 'kube-system') {
    if (name === 'kube-dns' && value === 53) return purpose.dns
    if (name === 'traefik' && value === 443) return purpose.https
    if (name === 'traefik' && value === 80) return purpose.http
    if (name === 'metrics-server') return purpose.metrics
  }
  if (namespace === games && protocol === 'UDP') return purpose.game
  if (namespace === router && protocol === 'UDP') return purpose.relay
  if (protocol !== 'TCP') return purpose.other
  if (namespace === games) {
    if (value === 1234) return purpose.rcon
    if (value === 8443) return purpose.health
    if (value === 8444) return purpose.management
  }
  if (namespace === router) {
    if (name === 'astro-api') return purpose.api
    if (name === 'astro-admission') return purpose.admission
    if (value === 8443) return purpose.controller
    if (value === 8445) return purpose.readiness
  }
  return purpose.other
}

function service(item: Fields, workloads: Candidate[]) {
  const spec = object(item.spec)
  const { name, namespace } = id(item)
  const candidates = select(workloads, namespace, spec.selector)
  const selected = candidates.map(({ report }) => report.kind + '/' + report.name)
  const type = spec.clusterIP === 'None' ? 'Headless' : str(spec.type, 'ClusterIP')
  const ips = strings(spec.clusterIPs)
  const externalIPs = strings(spec.externalIPs)
  const loadBalancer = addresses(item.status)
  const ports = rows(spec.ports).map((p) => {
    const protocol = str(p.protocol, 'TCP')
    const value = port(p.port)
    const targetPort = str(p.targetPort) || port(p.targetPort) || value
    const targets =
      typeof targetPort === 'string'
        ? candidates.flatMap(({ report }) =>
            report.ports.flatMap((t) =>
              t.name === targetPort && t.protocol === protocol && t.containerPort ? [t.containerPort] : [],
            ),
          )
        : targetPort
          ? [targetPort]
          : []
    return {
      name: str(p.name),
      port: value,
      protocol,
      targetPort,
      targets: [...new Set(targets)].sort((a, b) => a - b),
      nodePort: port(p.nodePort),
      purpose: describePort(namespace, name, protocol, value),
    }
  })
  return {
    namespace,
    name,
    type,
    clusterIPs: ips.length ? ips : [str(spec.clusterIP)].filter(Boolean),
    externalIPs,
    externalName: str(spec.externalName),
    loadBalancer,
    ports,
    selected,
  }
}

function ingress(item: Fields) {
  const spec = object(item.spec)
  const hosts = rows(spec.tls).flatMap((t) => strings(t.hosts))
  function route(backend: unknown, host: string, path: string) {
    const svc = object(object(backend).service)
    const destination = object(svc.port)
    return {
      host,
      path,
      tls: hosts.includes(host),
      service: str(svc.name),
      port: port(destination.number) ?? str(destination.name),
    }
  }
  const routes = rows(spec.rules).flatMap((rule) =>
    rows(object(rule.http).paths).map((p) => route(p.backend, str(rule.host, '*'), str(p.path, '/'))),
  )
  if (spec.defaultBackend) routes.push(route(spec.defaultBackend, '*', ' (default)'))
  return { ...id(item), ingressClass: str(spec.ingressClassName), addresses: addresses(item.status), routes }
}

export function network(snapshot: Snapshot) {
  const candidates = [
    ...snapshot.list('deployments').map((item) => workload(item, 'Deployment')),
    ...snapshot.list('daemonsets').map((item) => workload(item, 'DaemonSet')),
    ...snapshot.list('statefulsets').map((item) => workload(item, 'StatefulSet')),
    ...snapshot.list('pods').map((item) => workload(item, 'Pod')),
  ]
  return {
    workloads: candidates.map((c) => c.report),
    services: snapshot.list('services').map((s) => service(s, candidates)),
    ingresses: snapshot.list('ingresses').map(ingress),
  }
}

type Network = ReturnType<typeof network>

export function exposureRisks({ services, workloads, ingresses }: Network) {
  const risks = new Set<string>()
  for (const svc of services) {
    if (![router, games].includes(svc.namespace)) continue
    const outside =
      ['LoadBalancer', 'NodePort'].includes(svc.type) ||
      svc.externalIPs.length > 0 ||
      svc.loadBalancer.length > 0
    for (const p of svc.ports) {
      const exposed = outside || p.nodePort
      const rcon = p.protocol === 'TCP' && (p.port === 1234 || p.targets.includes(1234))
      if (rcon || (exposed && (svc.namespace === games || p.protocol !== 'UDP'))) {
        risks.add(messages.network.serviceRisk(`${svc.namespace}/${svc.name} ${p.port}/${p.protocol}`))
      }
    }
  }
  for (const w of workloads) {
    if (![router, games].includes(w.namespace)) continue
    if (w.hostNetwork || w.ports.some((p) => p.hostPort && (w.namespace === games || p.protocol !== 'UDP'))) {
      risks.add(messages.network.hostRisk(w.namespace + '/' + w.name))
    }
  }
  for (const ing of ingresses) {
    for (const r of ing.routes) {
      if (ing.namespace === games || (ing.namespace === router && (r.service !== 'astro-api' || !r.tls))) {
        risks.add(messages.network.ingressRisk(`${ing.namespace}/${ing.name} → ${r.service}`))
      }
    }
  }
  return [...risks]
}

export function renderNetwork(net: Network, portsOnly: boolean) {
  const lines: string[] = []
  for (const s of net.services) {
    const extra = [
      s.externalName,
      s.externalIPs.length ? 'externalIPs=' + s.externalIPs.join(',') : '',
      s.loadBalancer.length ? 'LB=' + s.loadBalancer.join(',') : '',
    ].filter(Boolean)
    lines.push([`Service ${s.namespace}/${s.name}`, s.type, ...s.clusterIPs, ...extra].join('  '))
    if (s.selected.length) lines.push(`  ${messages.network.selected}  ${s.selected.join(', ')}`)
    for (const p of s.ports) {
      const resolved =
        typeof p.targetPort === 'string' ? ' (' + (p.targets.join(',') || messages.network.unknown) + ')' : ''
      const node = p.nodePort ? '  NodePort=' + p.nodePort : ''
      lines.push(`  ${p.port}/${p.protocol} → ${p.targetPort}${resolved}${node}  ${p.purpose}`.trimEnd())
    }
  }
  for (const i of net.ingresses) {
    lines.push(`Ingress ${i.namespace}/${i.name}  ${i.ingressClass}  ${i.addresses.join(',')}`.trimEnd())
    for (const r of i.routes) {
      lines.push(
        `  ${r.tls ? 'TLS' : messages.network.noTls}  ${r.host}${r.path} → ${r.service || messages.network.otherResource} ${r.port}`.trimEnd(),
      )
    }
  }
  for (const w of net.workloads) {
    if (portsOnly && !w.ports.length && !w.hostNetwork) continue
    const health = w.desired === 0 ? messages.network.stopped : `Ready ${w.ready}/${w.desired}`
    lines.push(
      `${w.kind} ${w.namespace}/${w.name}  ${health} ${w.phase}${w.hostNetwork ? ' hostNetwork' : ''}`.trimEnd(),
    )
    if (!portsOnly)
      for (const c of w.claims) {
        lines.push(
          '  ' +
            messages.network.template(
              c.name,
              c.storageClass,
              c.whenScaled || messages.network.unset,
              c.whenDeleted || messages.network.unset,
            ),
        )
      }
    for (const p of w.ports) {
      const host = p.hostPort ? `  hostPort=${p.hostIP || '*'}:${p.hostPort}` : ''
      lines.push(`  ${p.container} ${p.name}  ${p.containerPort}/${p.protocol}${host}`)
    }
  }
  return lines
}
