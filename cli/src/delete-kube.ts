import { isDeepStrictEqual as equal } from 'node:util'
import type { Resource } from './inventory-pool.js'
import { messages } from './messages/index.js'
import type { Kubectl } from './world-pod.js'
import type { Pause } from './world-server.js'

export const games = 'astro-servers'
export const router = 'astro-router'
export const group = 'games.astroneer-cluster.github.io'
export const registrations = 'astroneerservers.' + group
export const retired = 'astroctl.mirolab.dev/retired'
export const app = 'app.kubernetes.io/name'
export const management = ['astro-api', 'astro-router-control', 'astro-router-relay']
export const lock = 'astroctl-deletion'
export function requireSafe(value: unknown): asserts value {
  if (!value) throw Error(messages.deletion.unsafe)
}
export function identity(obj: Resource) {
  const { uid, resourceVersion } = obj.metadata
  requireSafe(typeof uid === 'string' && uid && typeof resourceVersion === 'string' && resourceVersion)
  return { uid, resourceVersion }
}
export function sameVersion(before: Resource, after: Resource) {
  requireSafe(equal(identity(before), identity(after)) && !after.metadata.deletionTimestamp)
}

export type Kube = ReturnType<typeof operator>
export function operator(context: string, run: Kubectl, pause: Pause) {
  function decode(value: string): Resource {
    try {
      return JSON.parse(value)
    } catch {
      throw Error(messages.deletion.unsafe)
    }
  }
  async function command(ns: string, args: string[], body?: Resource) {
    const nsArgs = ns ? ['--namespace', ns] : []
    const result = await run(
      ['--context', context, ...nsArgs, '--request-timeout=15s', ...args],
      body && { input: [Buffer.from(JSON.stringify(body))] },
    )
    if (result.code !== 0) throw Error(messages.deletion.command(args[0]))
    return result.stdout
  }
  function get(ns: string, type: string, name: string): Promise<Resource>
  function get(ns: string, type: string, name: string, optional: true): Promise<Resource | undefined>
  async function get(
    ns: string,
    type: string,
    name: string,
    optional = false,
  ): Promise<Resource | undefined> {
    requireSafe(/^[a-z0-9][a-z0-9.-]*$/.test(name))
    const value = await command(ns, [
      'get',
      type + '/' + name,
      '-o',
      'json',
      ...(optional ? ['--ignore-not-found'] : []),
    ])
    if (optional && !value.trim()) return undefined
    const obj = decode(value)
    requireSafe(obj.metadata.name === name && (obj.metadata.namespace ?? '') === ns)
    identity(obj)
    if (!optional) requireSafe(!obj.metadata.deletionTimestamp)
    return obj
  }
  async function list(ns: string, type: string): Promise<Resource[]> {
    const data = decode(await command(ns, ['get', type, '-o', 'json']))
    requireSafe(Array.isArray(data.items) && !data.metadata?.continue)
    return data.items
  }
  async function replace(obj: Resource) {
    const { namespace, name, uid } = obj.metadata
    identity(obj)
    const updated = decode(await command(namespace, ['replace', '-f', '-', '-o', 'json'], obj))
    requireSafe(
      updated.metadata.uid === uid && updated.metadata.name === name && !updated.metadata.deletionTimestamp,
    )
    identity(updated)
    return updated as Resource
  }
  async function record(name: string, details: Resource) {
    const obj = {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { namespace: router, name },
      immutable: true,
      data: { 'deletion.json': JSON.stringify(details) },
    }
    await command(router, ['create', '-f', '-'], obj)
    const saved = await get(router, 'configmaps', name)
    requireSafe(saved.immutable === true && equal(saved.data, obj.data))
    return saved
  }
  async function remove(type: string, obj: Resource) {
    const { name, namespace } = obj.metadata
    const prefix =
      type === registrations
        ? '/apis/' + group + '/v1alpha1'
        : type === 'statefulsets.apps'
          ? '/apis/apps/v1'
          : '/api/v1'
    const path = prefix + '/namespaces/' + namespace + '/' + type.split('.')[0] + '/' + name
    await command(namespace, ['delete', '--raw', path, '-f', '-'], {
      apiVersion: 'v1',
      kind: 'DeleteOptions',
      preconditions: identity(obj),
    })
    for (let i = 0; i < 60; i++) {
      const found = await get(namespace, type, name, true)
      if (type === registrations) {
        requireSafe(
          found &&
            found.metadata.uid === obj.metadata.uid &&
            found.metadata.deletionTimestamp &&
            equal(found.metadata.finalizers, [retired]),
        )
        return
      }
      if (!found) return
      requireSafe(found.metadata.uid === obj.metadata.uid)
      await pause(1000)
    }
    throw Error(messages.deletion.pending(type + '/' + name))
  }
  async function drained(services: Resource[], wait = false) {
    for (let i = 0; ; i++) {
      let empty = true
      for (const service of services) {
        const live = await get(router, 'deployments.apps', service.metadata.name)
        requireSafe(live.metadata.uid === service.metadata.uid && live.spec.replicas === 0)
        if (live.status?.replicas) empty = false
      }
      const pods = await list(router, 'pods')
      if (
        empty &&
        !pods.some(
          (p) =>
            management.includes(p.metadata.labels?.[app]) ||
            management.some((name) => p.metadata.name.startsWith(name + '-')),
        )
      )
        return
      requireSafe(wait && i < 90)
      await pause(1000)
    }
  }
  async function available(d: Resource) {
    for (let i = 0; i < 120; i++) {
      const live = await get(router, 'deployments.apps', d.metadata.name)
      requireSafe(live.metadata.uid === d.metadata.uid && live.spec.replicas === d.spec.replicas)
      if (live.status?.availableReplicas === d.spec.replicas) return
      await pause(1000)
    }
    throw Error(messages.deletion.pending('deployments.apps/' + d.metadata.name))
  }
  async function supportsRetirement(deployment: Resource) {
    const control = management[1]
    const image = deployment.spec.template.spec.containers.find((c: Resource) => c.name === 'control')?.image
    try {
      // The exact build tested here must also be the one started after maintenance.
      requireSafe(typeof image === 'string' && /@sha256:[a-f0-9]{64}$/.test(image))
      const pods = (await list(router, 'pods')).filter((p) => p.metadata.labels?.[app] === control)
      requireSafe(pods.length === deployment.spec.replicas)
      for (const pod of pods) {
        requireSafe(
          !pod.metadata.deletionTimestamp &&
            pod.status?.phase === 'Running' &&
            pod.status.containerStatuses.some((c: Resource) => c.name === 'control' && c.ready) &&
            pod.spec.containers.some((c: Resource) => c.name === 'control' && c.image === image),
        )
        const owner = pod.metadata.ownerReferences.find(
          (r: Resource) => r.controller && r.kind === 'ReplicaSet',
        )
        const rs = await get(router, 'replicasets.apps', owner.name)
        requireSafe(
          owner.uid === rs.metadata.uid &&
            rs.metadata.ownerReferences.some(
              (r: Resource) =>
                r.controller &&
                r.kind === 'Deployment' &&
                r.name === control &&
                r.uid === deployment.metadata.uid,
            ),
        )
        const output = await command(router, [
          'exec',
          pod.metadata.name,
          '-c',
          'control',
          '--',
          '/usr/local/bin/astro-router',
          'capabilities',
        ])
        requireSafe(output.split(/\r?\n/).includes('skip-terminating-registrations/v1'))
        sameVersion(pod, await get(router, 'pods', pod.metadata.name))
      }
      sameVersion(deployment, await get(router, 'deployments.apps', control))
    } catch {
      throw Error(messages.deletion.router)
    }
  }
  return { get, list, replace, record, remove, drained, available, supportsRetirement }
}
