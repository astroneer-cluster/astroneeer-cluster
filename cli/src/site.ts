import { isIPv4 } from 'node:net'
import { parse, stringify } from 'yaml'
import { mkdirSync, readFileSync, writeFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { messages } from './messages/index.js'

type Site = { publicIp: string; publicPort: number; originIp: string }
export type InstallOptions = {
  gameCpu?: string
  gameMemory?: string
  source?: string
  ingress?: string
  publicIp?: string
  publicPort?: string
  originIp?: string
}
const sitePath = 'deploy/k3s/overlays/site'
export function gameRequests({ gameCpu, gameMemory }: InstallOptions) {
  if (gameCpu === undefined && gameMemory === undefined) return
  if (gameCpu !== undefined && !/^[1-9]\d{0,5}m?$/.test(gameCpu)) throw Error(messages.performance.cpu)
  if (gameMemory !== undefined && !/^[1-9]\d{0,5}(Mi|Gi)$/.test(gameMemory))
    throw Error(messages.performance.memory)
  // Admission compares the exact object after Kubernetes normalizes quantities.
  const cpu =
    gameCpu?.endsWith('m') && Number(gameCpu.slice(0, -1)) % 1000 === 0
      ? String(Number(gameCpu.slice(0, -1)) / 1000)
      : gameCpu
  const memory =
    gameMemory?.endsWith('Mi') && Number(gameMemory.slice(0, -2)) % 1024 === 0
      ? Number(gameMemory.slice(0, -2)) / 1024 + 'Gi'
      : gameMemory
  if (memory?.endsWith('Gi') && Number(memory.slice(0, -2)) >= 1024) throw Error(messages.performance.memory)
  return { ...(cpu && { cpu }), ...(memory && { memory }) }
}
export function stageRequests(root: string, opts: InstallOptions, fresh: boolean) {
  const requests = gameRequests(opts)
  if (!requests) return
  const { cpu, memory } = requests
  const base = join(root, 'deploy/k3s')
  function configure(resource: any) {
    const game = resource.spec.template.spec.containers.find((item: any) => item.name === 'game')
    if (!fresh) {
      if (!isDeepStrictEqual(game.resources?.requests, requests)) throw Error(messages.site.different)
      return
    }
    if (Object.keys(game.resources ?? {}).length) throw Error(messages.site.different)
    game.resources = { requests }
  }
  const patch = join(base, 'base/game-pod.yaml')
  const pod = parse(readFileSync(patch, 'utf8'))
  configure(pod)
  if (fresh) writeFileSync(patch, stringify(pod, { lineWidth: 0 }))
  for (const profile of ['single-node-playit', 'single-node-direct', 'multi-node-direct']) {
    const dir = join(base, 'overlays', profile + '-provisioning')
    const templatePath = join(dir, 'template.json')
    const configPath = join(dir, 'config.json')
    const template = JSON.parse(readFileSync(templatePath, 'utf8'))
    const config = JSON.parse(readFileSync(configPath, 'utf8'))
    if (config.provisioning.template_revision !== template.revision) throw Error(messages.site.different)
    configure(template.resources.find((item: any) => item.kind === 'StatefulSet'))
    if (!fresh) continue
    template.revision += `-cpu-${cpu ?? 'none'}-mem-${memory?.toLowerCase() ?? 'none'}`
    config.provisioning.template_revision = template.revision
    writeFileSync(templatePath, JSON.stringify(template, null, 2) + '\n')
    writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n')
  }
}
const internal = /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/
const special =
  /^(0\.|127\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|192\.0\.0\.|192\.88\.99\.|198\.1[89]\.)/
export function chooseSite(opts: InstallOptions): Site | undefined {
  const { publicIp, originIp, publicPort, ingress } = opts
  if (ingress !== 'playit' && [publicIp, originIp, publicPort].every((x) => x === undefined)) return
  if (ingress === 'direct' || !publicIp || !originIp || !publicPort) throw Error(messages.site.options)
  if (!isIPv4(publicIp) || internal.test(publicIp) || special.test(publicIp) || parseInt(publicIp, 10) >= 224)
    throw Error(messages.site.publicIp)
  if (!isIPv4(originIp) || !internal.test(originIp)) throw Error(messages.site.originIp)
  if (!/^[1-9]\d{0,4}$/.test(publicPort) || Number(publicPort) > 65535) throw Error(messages.site.port)
  return { publicIp, publicPort: Number(publicPort), originIp }
}
export function checkSite(root: string, site?: Site) {
  const path = join(root, sitePath)
  const dir = lstatSync(path, { throwIfNoEntry: false })
  if (!site && !dir) return
  if (
    site &&
    dir?.isDirectory() &&
    ['settings.json', 'kustomization.yaml'].every((file) =>
      lstatSync(join(path, file), { throwIfNoEntry: false })?.isFile(),
    ) &&
    isDeepStrictEqual(JSON.parse(readFileSync(join(path, 'settings.json'), 'utf8')), site)
  )
    return
  throw Error(messages.site.different)
}
export function prepareSite(root: string, site: Site) {
  const path = join(root, sitePath)
  const data = JSON.parse(readFileSync(join(root, 'deploy/k3s/base/management/registry.json'), 'utf8'))
  const endpoint = site.publicIp + ':' + site.publicPort
  const factory = data.servers.filter((s: any) => s.server_id === 'factory')
  if (
    factory.length !== 1 ||
    data.servers.some(
      (s: any) =>
        s.server_id !== 'factory' && (s.listener_port === site.publicPort || s.endpoint === endpoint),
    )
  )
    throw Error(messages.site.conflict)
  Object.assign(factory[0], { endpoint, listener_port: site.publicPort, game_service_port: site.publicPort })
  const template = readFileSync(
    join(root, 'deploy/k3s/overlays/single-node-playit/site-template.yaml'),
    'utf8',
  )
  const rendered = template.replace(/\$\$|\$\{(\w+)\}/g, (match, key) => {
    if (match === '$$') return '$'
    if (!Object.hasOwn(site, key)) throw Error(messages.site.template)
    return String(site[key as keyof Site])
  })
  mkdirSync(path, { mode: 0o700 })
  writeFileSync(join(path, 'settings.json'), JSON.stringify(site, null, 2) + '\n')
  writeFileSync(join(path, 'registry.json'), JSON.stringify(data, null, 2) + '\n')
  writeFileSync(join(path, 'kustomization.yaml'), rendered)
  return path
}
