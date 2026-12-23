import { isIPv4 } from 'node:net'
import { mkdirSync, readFileSync, writeFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

type Site = { publicIp: string; publicPort: number; originIp: string }
export type InstallOptions = {
  source?: string
  ingress?: string
  publicIp?: string
  publicPort?: string
  originIp?: string
}
const sitePath = 'deploy/k3s/overlays/site'
const internal = /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/
const special =
  /^(0\.|127\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|192\.0\.0\.|192\.88\.99\.|198\.1[89]\.)/
export function chooseSite(opts: InstallOptions): Site | undefined {
  const { publicIp, originIp, publicPort, ingress } = opts
  if (ingress !== 'playit' && [publicIp, originIp, publicPort].every((x) => x === undefined)) return
  if (ingress === 'direct' || !publicIp || !originIp || !publicPort)
    throw Error('Playit 전용 --public-ip, --public-port, --origin-ip를 모두 입력하세요.')
  if (!isIPv4(publicIp) || internal.test(publicIp) || special.test(publicIp) || parseInt(publicIp, 10) >= 224)
    throw Error('공인 또는 문서 예시용 IPv4를 지정하세요.')
  if (!isIPv4(originIp) || !internal.test(originIp)) throw Error('서비스 범위 안의 사설 IPv4를 지정하세요.')
  if (!/^[1-9]\d{0,4}$/.test(publicPort) || Number(publicPort) > 65535)
    throw Error('유효한 UDP 포트를 지정하세요.')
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
  throw Error('기존 설치와 다른 구성입니다. 새 설치 경로를 지정하세요.')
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
    throw Error('공개 주소 또는 포트가 다른 서버와 충돌합니다.')
  Object.assign(factory[0], { endpoint, listener_port: site.publicPort, game_service_port: site.publicPort })
  const template = readFileSync(
    join(root, 'deploy/k3s/overlays/single-node-playit/site-template.yaml'),
    'utf8',
  )
  const rendered = template.replace(/\$\$|\$\{(\w+)\}/g, (match, key) => {
    if (match === '$$') return '$'
    if (!Object.hasOwn(site, key)) throw Error('잘못된 사이트 템플릿')
    return String(site[key as keyof Site])
  })
  mkdirSync(path, { mode: 0o700 })
  writeFileSync(join(path, 'settings.json'), JSON.stringify(site, null, 2) + '\n')
  writeFileSync(join(path, 'registry.json'), JSON.stringify(data, null, 2) + '\n')
  writeFileSync(join(path, 'kustomization.yaml'), rendered)
  return path
}
