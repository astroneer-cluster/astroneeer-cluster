#!/usr/bin/env node
import { lab, exercises } from './lab.js'
import { Command, InvalidArgumentError, Option } from 'commander'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect, login, logout, type Options } from './api.js'
import { failed } from './contract.js'
import { bootstrap, deploy, install, playit, upgrade } from './deploy.js'
import { inventory } from './inventory/index.js'
import { issue, reservations } from './provisioning.js'
import { storage } from './storage.js'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const cli = new Command()
  .name('astroctl')
  .version(pkg.version)
  .description('Astroneer 게임 관리와 K3s 운영 도구 · 처음에는 astroctl cluster explain')
  .option('--home <path>', '설치 위치 (ASTRONEER_HOME 또는 ~/.astroneer)')
  .option('--json', '자동화를 위한 JSON 출력')
  .showHelpAfterError()
function home() {
  const value =
    cli.opts().home ?? (process.env.ASTRONEER_HOME?.trim() ? process.env.ASTRONEER_HOME : '~/.astroneer')
  if (!value.trim()) throw Error('--home 경로를 입력하세요.')
  return /^~(?:[\\/]|$)/.test(value) ? resolve(homedir(), value.slice(2)) : resolve(value)
}
function print(data: unknown, text?: string) {
  if (cli.opts().json) console.log(JSON.stringify(data))
  else console.log(text ?? JSON.stringify(data, null, 2))
}
function result(data: { state: string }) {
  if (failed(data.state)) process.exitCode = 1
  print(data)
}
function seconds(raw: string) {
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 86400)
    throw new InvalidArgumentError('1~86400초를 입력하세요.')
  return Number(raw)
}
function wait(cmd: Command) {
  return cmd
    .option('--wait', '완료될 때까지 작업을 조회')
    .option('--timeout <seconds>', '작업 대기 제한(초)', seconds, 600)
}
function write(cmd: Command) {
  return wait(cmd).option('--key <key>', '동일한 요청을 재시도할 때 같은 키를 사용')
}
const target = (cmd: Command) => cmd.requiredOption('--context <name>', 'kubectl 컨텍스트')
const apply = (cmd: Command) => target(cmd).option('--apply', '미리본 변경을 실행')
const client = () => connect(home())
cli
  .command('init')
  .description('설치 위치를 준비하고 진행 순서를 안내')
  .action(() => {
    const path = home()
    mkdirSync(path, { recursive: true, mode: 0o700 })
    const steps = [
      'astroctl cluster explain',
      'astroctl doctor --context NAME',
      'astroctl cluster install',
      'astroctl auth login --url https://HOST --token-file PATH',
    ]
    const guide = join(path, 'README.txt')
    if (!existsSync(guide)) writeFileSync(guide, steps.join('\n') + '\n', { mode: 0o600, flag: 'wx' })
    print(
      { home: path, steps },
      [
        `설치 경로  ${path}`,
        '클러스터 관리자는 먼저 구성과 권한을 확인하세요.',
        ...steps.slice(0, 3),
        '기존 게임 서버를 관리하려면 API에 로그인하세요.',
        steps[3],
      ].join('\n'),
    )
  })
const auth = cli.command('auth').description('HTTPS API 토큰 인증')
auth
  .command('login')
  .description('토큰을 확인하고 연결 정보 저장')
  .requiredOption('--url <origin>', '공개 HTTPS 주소')
  .requiredOption('--token-file <path>', '개인 Bearer 토큰 파일')
  .option('--ca <path>', '사설 CA 인증서')
  .action(async (o) => print(await login(home(), o)))
auth
  .command('status')
  .description('현재 토큰과 권한 다시 확인')
  .action(async () => print(await client().me()))
auth
  .command('logout')
  .description('로컬 연결 정보 삭제')
  .action(() => {
    logout(home())
    print({ loggedOut: true }, '연결 정보를 삭제했습니다. 토큰은 서버에서 별도로 폐기하세요.')
  })
cli
  .command('list')
  .description('허용된 서버 ID와 권한 확인 (등록 전 권한 포함)')
  .action(async () => {
    const { servers } = await client().me()
    print(
      servers,
      [
        '서버 ID  권한 (실제 등록 여부는 별도로 확인)',
        ...Object.entries(servers).map(([id, p]) => id + '  ' + p),
      ].join('\n'),
    )
  })
for (const kind of ['status', 'players', 'saves'] as const) {
  cli
    .command(kind + ' <server>')
    .description({ status: '게임 상태', players: '접속 플레이어', saves: '저장 목록' }[kind])
    .action(async (server) => print(await client().read(server, kind)))
}
for (const kind of ['create', 'start', 'stop', 'restart'] as const) {
  write(cli.command(kind + ' <server>'))
    .description(
      {
        create: '서버 등록 요청',
        start: '서버 시작',
        stop: '저장 후 서버 중지 요청',
        restart: '중지 성공 확인 후 시작',
      }[kind],
    )
    .action(async (id, opts) =>
      result(await (kind === 'restart' ? client().restart(id, opts) : client().submit(id, kind, opts))),
    )
}
wait(cli.command('operation <server> <id>'))
  .description('작업 결과 조회')
  .action(async (server, id, opts) => {
    const api = client(),
      receipt = await api.operation(server, id)
    result(opts.wait ? await api.follow(server, receipt, opts.timeout) : receipt)
  })
async function game(server: string, opts: Options, body: unknown) {
  result(await client().submit(server, 'actions', opts, body))
}
write(cli.command('save <server> [name]'))
  .description('현재 월드 저장')
  .action((s, n, o) => game(s, o, { type: 'save_world', name: n }))
write(cli.command('kick <server> <player-id>'))
  .description('플레이어 ID로 내보내기')
  .action((s, id, o) => game(s, o, { type: 'kick_player', player_id: id }))
write(cli.command('category <server> <player-name> <category>'))
  .description('플레이어 분류 설정')
  .action((s, n, c, o) => game(s, o, { type: 'set_player_category', player_name: n, category: c }))
write(cli.command('whitelist <server> <setting>'))
  .description('허용 목록 제한 on 또는 off')
  .action((s, v, o) => {
    if (!['on', 'off'].includes(v)) throw Error('on 또는 off를 입력하세요.')
    return game(s, o, { type: 'set_whitelist', enabled: v === 'on' })
  })
const world = cli.command('world').description('월드 관리')
write(world.command('create <server> <name>'))
  .addOption(
    new Option('--mode <mode>').choices(['standard', 'megatech', 'glitchwalkers']).default('standard'),
  )
  .action((s, n, o) => game(s, o, { type: 'create_world', name: n, mode: o.mode }))
write(world.command('load <server> <name>')).action((s, n, o) => game(s, o, { type: 'load_world', name: n }))
write(cli.command('shutdown <server>'))
  .description('게임 프로세스 종료 요청 (재시작될 수 있음)')
  .action((s, o) => game(s, o, { type: 'shutdown_server' }))

const cluster = cli.command('cluster').description('K3s 구성 설명, 조회, 설치 및 변경')
for (const [mode, label] of Object.entries({
  explain: '기본 구성과 통신 경로 설명 (오프라인)',
  status: '실제 워크로드, 네트워크, 스토리지 현황',
  ports: '포트와 대상 및 노출 경로',
  namespaces: '전체 네임스페이스와 역할',
  verify: '배포 후 기본 점검',
  doctor: 'K3s 노드와 스토리지 등 기본 진단',
})) {
  const cmd = (mode === 'doctor' ? cli : cluster).command(mode).description(label)
  if (mode !== 'explain') target(cmd).option('--namespace <name>', '지정한 네임스페이스만 조회')
  cmd.action(async (opts) => {
    const report = await inventory(mode, opts)
    if (!report.ok) process.exitCode = 1
    print(report.data, report.text)
  })
}
cluster
  .command('install')
  .description('내장 배포 파일을 로컬에 준비')
  .addOption(new Option('--ingress <type>').choices(['direct', 'playit']))
  .option('--source <dir>', '검토된 astroneeer-cluster 체크아웃')
  .option('--public-ip <ip>', 'Playit IPv4')
  .option('--public-port <port>', 'Playit UDP 포트')
  .option('--origin-ip <ip>', '예약한 릴레이 ClusterIP')
  .action((opts) => print(install(home(), opts)))
apply(cluster.command('deploy'))
  .requiredOption('--overlay <name>', 'Kustomize 오버레이')
  .description('구성 확인과 최초 설치')
  .action((opts) => print(deploy(home(), opts)))
apply(cluster.command('upgrade <server>'))
  .requiredOption('--image <digest>', '게임 이미지 (이름@sha256:...)')
  .description('중지된 정적 서버 한 대의 게임 이미지만 갱신')
  .action((server, opts) => print(upgrade(server, opts)))
apply(cluster.command('bootstrap'))
  .description('정적 서버의 수명 주기 상태 초기화')
  .action((opts) => print(bootstrap(home(), opts)))
apply(cluster.command('reservations'))
  .description('라우팅 슬롯 점검과 초기화')
  .requiredOption('--registry <path>')
  .requiredOption('--inventory <path>')
  .action((o) => print(reservations(home(), o)))
apply(cli.command('certificate').description('체커 인증서 관리').command('issue'))
  .description('대기 중인 등록에 인증서 발급 (전용 계정)')
  .requiredOption('--ca <path>')
  .requiredOption('--key <path>')
  .requiredOption('--client-ca <path>')
  .option('--watch', '신규 등록 대기')
  .option('--impersonate-issuer', '인증서 발급자 계정으로 실행')
  .action(async (o) => print(await issue(home(), o)))
const tunnel = cli.command('playit').description('Playit 터널 Secret 관리')
target(tunnel.command('status'))
  .description('Secret 존재 여부 확인')
  .action((o) => print(playit(o)))
apply(tunnel.command('setup'))
  .description('기존 Secret을 유지하며 설정')
  .option('--secret-file <path>', '생략하면 적용 시 터미널에서 비공개 입력')
  .action((o) => print(playit(o)))
apply(cli.command('backup <server>'))
  .description('중지된 서버의 CSI 스냅샷 생성')
  .requiredOption('--snapshot <name>')
  .requiredOption('--snapshot-class <name>')
  .action(async (s, o) => print(await storage('backup', s, o)))
apply(cli.command('restore <server>'))
  .description('CSI 스냅샷을 별도 PVC에 복원')
  .requiredOption('--snapshot <name>')
  .requiredOption('--claim <name>')
  .action(async (s, o) => print(await storage('restore', s, o)))

cli
  .command('lab')
  .description('격리 테스트 클러스터 전용 검증 도구')
  .addHelpText('after', '\n' + exercises.join('\n'))
  .action(function () {
    this.help()
  })
try {
  if (process.argv[2] === 'lab' && process.argv[3] && !process.argv[3].startsWith('-'))
    await lab(process.argv[3], process.argv.slice(4))
  else await cli.parseAsync()
} catch (error) {
  const message =
    error instanceof Error && error.constructor === Error && !('code' in error)
      ? error.message
      : '명령 실패. 경로, 파일 형식 및 접근 권한을 확인하세요.'
  console.error(
    cli.opts().json ? JSON.stringify({ error: message }) : message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' '),
  )
  process.exitCode = 1
}
