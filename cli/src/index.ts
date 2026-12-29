#!/usr/bin/env node
import { lab, exercises } from './lab.js'
import { Command, InvalidArgumentError, Option } from 'commander'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect, login, logout, type Options } from './api.js'
import { addServer } from './create.js'
import { failed, type Receipt } from './contract.js'
import { Terminal, interactive, approveDeletion, gameReport, operationReport, accountReport } from './terminal.js'
import { menu } from './menu.js'
import {
  installReport, deployReport, upgradeReport, bootstrapReport, reservationsReport,
  issueReport, playitReport, storageReport,
} from './operator-report.js'
import { acl, describe } from './acl.js'
import type { Intent } from './acl-policy.js'
import { setAdmin } from './admin.js'
import { deleteServer } from './delete.js'
import { consent, gatewaySources, offerMapping, retryCleanup } from './gateway.js'
import { agentFiles } from './agent-files.js'
import { bootstrap, deploy, install, playit, upgrade } from './deploy.js'
import { layout, text } from './help.js'
import { inventory } from './inventory/index.js'
import { diagnose } from './performance.js'
import { kubeconfig } from './kubeconfig.js'
import { messages } from './messages/index.js'
import { issue, reservations } from './provisioning.js'
import { storage } from './storage.js'
import { usageError } from './usage.js'
import { checkUpdates, notice } from './updates.js'
import { backupWorld, restoreWorld } from './world.js'

// Every kubectl that a command starts inherits this.
const config = kubeconfig()
if (config) process.env.KUBECONFIG = config

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const cli = new Command()
  .name('astroctl')
  .configureHelp(layout)
  .configureOutput({ outputError: (message, write) => write(usageError(message)) })
  .helpOption('-h, --help', text.help)
  .helpCommand('help [command]', text.help)
  .version(pkg.version, '-V, --version', text.version)
  .description(text.app)
  .option('--home <path>', text.home)
  .option('--json', text.json)
  .showHelpAfterError()
function home() {
  const value =
    cli.opts().home ?? (process.env.ASTRONEER_HOME?.trim() ? process.env.ASTRONEER_HOME : '~/.astroneer')
  if (!value.trim()) throw Error(messages.cli.home)
  return /^~(?:[\\/]|$)/.test(value) ? resolve(homedir(), value.slice(2)) : resolve(value)
}
let terminal: Terminal | undefined
cli.hook('preAction', (_root, cmd) => {
  if (cli.opts().json || !interactive() || ['capabilities', 'gateway-sources'].includes(cmd.name())) return
  terminal = new Terminal()
  const parent = cmd.parent === cli ? '' : cmd.parent?.name() + ' '
  const name = parent + cmd.name()
  const id = cmd.registeredArguments[0]?.name() === 'server' ? cmd.args[0] : undefined
  const target = id && /^[a-z][a-z0-9-]{0,39}$/.test(id) ? ' · ' + id : ''
  // These adapters own their prompts and output, including the installer's individual steps.
  if (cmd.name() === 'create' && cmd.opts().context) return
  if (name === 'playit setup' && cmd.opts().apply && !cmd.opts().secretFile) return
  terminal.step('astroctl ' + name + target)
})

function print(data: unknown, message: string) {
  terminal?.finish(!process.exitCode)
  if (cli.opts().json) console.log(JSON.stringify(data))
  else console.log(message)
}
// Results go to the standard output, so that scripts can read them.
function report<T>(data: T, format: (value: T) => string) {
  print(data, cli.opts().json ? '' : format(data))
}
function progress(message: string) {
  if (terminal) terminal.step(message)
  else console.error(message)
}
function update(receipt: Receipt) {
  const stage = 'stage' in receipt && receipt.stage ? ' · ' + receipt.stage : ''
  const state = messages.api.states[receipt.state]
  const action = 'action' in receipt && receipt.action ? ' · ' + receipt.action : ''
  terminal?.step(receipt.server_id + action + ' · ' + state + stage)
}
async function confirmGateway(question: string) {
  terminal?.finish()
  return !!terminal && consent(question)
}
function result(data: Receipt, title?: string) {
  if (failed(data.state)) process.exitCode = 1
  report(data, (receipt) => operationReport(receipt, title))
}
function seconds(raw: string) {
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 86400)
    throw new InvalidArgumentError(text.secondsRange)
  return Number(raw)
}
function wait(cmd: Command) {
  return cmd.option('--wait', text.wait).option('--timeout <seconds>', text.timeout, seconds, 600)
}
function write(cmd: Command) {
  return wait(cmd).option('--key <key>', text.key)
}
const target = (cmd: Command) => cmd.requiredOption('--context <name>', text.context)
const apply = (cmd: Command) => target(cmd).option('--apply', text.apply)
const client = () => connect(home(), terminal ? update : undefined)
cli
  .command('init')
  .description(text.init)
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
    const agents = agentFiles(path)
    print(
      { home: path, steps, agents },
      [
        messages.cli.initPath(path),
        messages.cli.initCluster,
        ...steps.slice(0, 3),
        messages.cli.initApi,
        steps[3],
        messages.cli.initAgents,
        ...(agents.kept.length ? [messages.cli.initKept(agents.kept.join(', '))] : []),
      ].join('\n'),
    )
  })
const auth = cli.command('auth').description(text.auth)
auth
  .command('login')
  .description(text.login)
  .requiredOption('--url <origin>', text.loginUrl)
  .requiredOption('--token-file <path>', text.loginToken)
  .option('--ca <path>', text.loginCa)
  .action(async (o) => {
    const data = await login(home(), o)
    report(data, accountReport)
  })
auth
  .command('status')
  .description(text.authStatus)
  .action(async () => {
    const data = await client().me()
    report(data, accountReport)
  })
auth
  .command('logout')
  .description(text.logout)
  .action(() => {
    logout(home())
    print({ loggedOut: true }, messages.cli.loggedOut)
  })
cli
  .command('list')
  .description(text.list)
  .action(async () => {
    const { servers } = await client().me()
    print(servers, [messages.cli.list, ...Object.entries(servers).map(([id, p]) => id + '  ' + p)].join('\n'))
  })
for (const kind of ['status', 'players', 'saves'] as const) {
  cli
    .command(kind + ' <server>')
    .description(text[kind])
    .action(async (server) => {
      const data = await client().read(server, kind)
      report(data, gameReport)
    })
}
write(cli.command('create <server>'))
  .description(text.create)
  .option('--context <name>', text.createContext)
  .action(async (id, opts, cmd: Command) => {
    if (opts.context === undefined) return result(await client().submit(id, 'create', opts), text.create)
    if (
      cli.opts().json ||
      opts.wait ||
      opts.key !== undefined ||
      cmd.getOptionValueSource('timeout') === 'cli'
    )
      throw Error(messages.cli.createInteractive)
    addServer(home(), id, opts.context)
  })
for (const kind of ['start', 'stop', 'restart'] as const) {
  write(cli.command(kind + ' <server>'))
    .description(text[kind])
    .action(async (id, opts) => {
      const api = client()
      const receipt = kind === 'restart' ? await api.restart(id, opts) : await api.submit(id, kind, opts)
      result(receipt, text[kind])
    })
}
wait(cli.command('operation <server> <id>'))
  .description(text.operation)
  .action(async (server, id, opts) => {
    const api = client(),
      receipt = await api.operation(server, id)
    result(opts.wait ? await api.follow(server, receipt, opts.timeout) : receipt)
  })
async function game(server: string, opts: Options, body: unknown, title: string) {
  result(await client().submit(server, 'actions', opts, body), title)
}
write(cli.command('save <server> [name]'))
  .description(text.save)
  .action((s, n, o) => game(s, o, { type: 'save_world', name: n }, text.save))
write(cli.command('kick <server> <player-id>'))
  .description(text.kick)
  .action((s, id, o) => game(s, o, { type: 'kick_player', player_id: id }, text.kick))
write(cli.command('category <server> <player-name> <category>'))
  .description(text.category)
  .action((s, n, c, o) => {
    // The console of the game would register another name.
    if (/[^ -~]/.test(n)) throw Error(messages.admin.ascii)
    return game(s, o, { type: 'set_player_category', player_name: n, category: c }, text.category)
  })
write(cli.command('whitelist <server> <setting>'))
  .description(text.whitelist)
  .action((s, v, o) => {
    if (!['on', 'off'].includes(v)) throw Error(messages.cli.onOff)
    return game(s, o, { type: 'set_whitelist', enabled: v === 'on' }, text.whitelist)
  })
const rules = cli.command('acl').description(messages.acl.title)
const deadline = (cmd: Command) => cmd.option('--timeout <seconds>', text.timeout, seconds, 30)
const change = (cmd: Command) => deadline(cmd).option('--apply', text.apply)
async function policy(server: string, opts: { timeout: number; apply?: boolean }, intent?: Intent) {
  const r = await acl(home(), server, intent, opts, (plan) => {
    if (cli.opts().json) progress(JSON.stringify({ plan: describe(plan, false, true) }))
    else {
      terminal?.finish()
      console.log(describe(plan, false))
      terminal?.step(messages.acl.applying)
    }
  })
  if (r.status !== 'applied') process.exitCode = 1
  print(r, describe(r) + (r.preview ? '\n' + messages.acl.preview : ''))
}
deadline(rules.command('list <server>'))
  .description(messages.acl.list)
  .action((server, opts) => policy(server, opts))
change(rules.command('add <server> <ipv4-or-cidr>'))
  .description(messages.acl.add)
  .option('--expires-at <utc>', messages.acl.expiry)
  .action((server, value, opts) => policy(server, opts, { action: 'add', value, expiresAt: opts.expiresAt }))
change(rules.command('remove <server> <entry-id>'))
  .description(messages.acl.remove)
  .action((server, value, opts) => policy(server, opts, { action: 'remove', value }))
change(rules.command('mode <server> <mode>'))
  .description(messages.acl.mode)
  .action((server, value, opts) => policy(server, opts, { action: 'mode', value }))

const world = cli.command('world').description(text.world)
write(world.command('create <server> <name>'))
  .description(text.worldCreate)
  .addOption(
    new Option('--mode <mode>').choices(['standard', 'megatech', 'glitchwalkers']).default('standard'),
  )
  .action((s, n, o) => game(s, o, { type: 'create_world', name: n, mode: o.mode }, text.worldCreate))
write(world.command('load <server> <name>'))
  .description(text.worldLoad)
  .action((s, n, o) => game(s, o, { type: 'load_world', name: n }, text.worldLoad))
write(cli.command('shutdown <server>'))
  .description(text.shutdown)
  .action((s, o) => game(s, o, { type: 'shutdown_server' }, text.shutdown))

cli
  .command('updates')
  .description(messages.updates.help)
  .option('--context <name>', text.context)
  .action(async (opts) => {
    const report = await checkUpdates(pkg.version, opts.context)
    print(report.data, report.text)
  })

const cluster = cli.command('cluster').description(text.cluster)
for (const [mode, label] of Object.entries({
  explain: text.explain,
  status: text.clusterStatus,
  ports: text.ports,
  namespaces: text.namespaces,
  verify: text.verify,
  doctor: text.doctor,
})) {
  const cmd = (mode === 'doctor' ? cli : cluster).command(mode).description(label)
  if (mode !== 'explain') target(cmd).option('--namespace <name>', text.namespace)
  if (mode === 'doctor')
    cmd
      .option('--performance <server>', messages.performance.help)
      .option('--profile-fps', messages.performance.profile)
      .option('--tunnel <ipv4>', messages.performance.ping)
  cmd.action(async (opts) => {
    if (opts.performance !== undefined) {
      const report = await diagnose(home(), opts)
      if (report.data.discovery !== 'verified') process.exitCode = 1
      return print(report.data, report.text)
    }
    if (opts.tunnel !== undefined || opts.profileFps) throw Error(messages.performance.target)
    const report = await inventory(mode, opts)
    if (!report.ok) process.exitCode = 1
    print(report.data, report.text)
    if (
      mode === 'status' &&
      !cli.opts().json &&
      process.stdout.isTTY &&
      'images' in report &&
      report.images
    ) {
      try {
        const message = await notice(home(), pkg.version, report.images)
        if (message) console.log(message)
      } catch {
        // A best-effort update check must not change the result of cluster status.
      }
    }
  })
}
cluster
  .command('install')
  .description(text.install)
  .addOption(new Option('--ingress <type>').choices(['direct', 'playit']))
  .option('--source <dir>', text.source)
  .option('--public-ip <ip>', text.publicIp)
  .option('--public-port <port>', text.publicPort)
  .option('--origin-ip <ip>', text.originIp)
  .option('--game-cpu <quantity>', messages.performance.cpu)
  .option('--game-memory <quantity>', messages.performance.memory)
  .action((opts) => report(install(home(), opts), installReport))
apply(cluster.command('deploy'))
  .requiredOption('--overlay <name>', text.overlay)
  .description(text.deploy)
  .action((opts) => report(deploy(home(), opts), deployReport))
apply(cluster.command('upgrade <server>'))
  .requiredOption('--image <digest>', text.image)
  .option('--game-cpu <quantity>', messages.performance.cpu)
  .option('--game-memory <quantity>', messages.performance.memory)
  .description(text.upgrade)
  .action((server, opts) => report(upgrade(server, opts), upgradeReport))
apply(cluster.command('bootstrap'))
  .description(text.bootstrap)
  .action((opts) => report(bootstrap(home(), opts), bootstrapReport))
apply(cluster.command('reservations'))
  .description(text.reservations)
  .requiredOption('--registry <path>')
  .requiredOption('--inventory <path>')
  .action((o) => report(reservations(home(), o), reservationsReport))
apply(cli.command('certificate').description(text.certificate).command('issue'))
  .description(text.issue)
  .requiredOption('--ca <path>')
  .requiredOption('--key <path>')
  .requiredOption('--client-ca <path>')
  .option('--watch', text.watch)
  .option('--impersonate-issuer', text.impersonate)
  .action(async (o) => report(await issue(home(), o), issueReport))
const tunnel = cli.command('playit').description(text.playit)
target(tunnel.command('status'))
  .description(text.playitStatus)
  .action((o) => report(playit(o), playitReport))
apply(tunnel.command('setup'))
  .description(text.playitSetup)
  .option('--secret-file <path>', text.secretFile)
  .action((o) => report(playit(o), playitReport))
apply(cli.command('admin <server> <profile>'))
  .description(text.admin)
  .option('--remove', text.adminRemove)
  .action(async (server, profile, o) => {
    const result = await setAdmin(server, profile, o, { api: client, note: progress })
    print(result.data, result.text)
  })
// The installer checks support for managed gateway and retirement safeguards before enrollment.
cli.command('capabilities', { hidden: true }).action(() => print(['static-ip-acl/v1'], 'static-ip-acl/v1'))
cli.command('gateway-sources <lan> <wan> <port>', { hidden: true })
  .option('--manual')
  .action((lan, wan, port, opts) => {
    const sources = gatewaySources(lan, wan, Number(port), undefined, opts.manual ? 'manual' : 'upnp')
    print(sources, sources)
  })
target(cli.command('gateway <server>'))
  .description(text.gateway)
  .option('--cleanup', text.cleanup)
  .action(async (server, o) => {
    const auth = { confirm: confirmGateway }
    const result = o.cleanup
      ? await retryCleanup(home(), server, auth, o.context)
      : await offerMapping(home(), server, auth, o.context)
    if (result.status === 'pending') process.exitCode = 1
    print(result, result.message)
  })
apply(cli.command('delete <server>'))
  .description(text.delete)
  .option('--confirm <server>', text.confirmDeletion)
  .option('--maintenance', text.maintenance)
  .option('--preview', text.previewDeletion)
  .action(async (server, o) => {
    const explicit = o.apply || o.maintenance || o.confirm !== undefined
    if (o.preview && explicit) throw Error(messages.deletion.previewConflict)
    const guided = terminal && !o.preview && !explicit
    const result = await deleteServer(home(), server, o, {
      step: (step: string) => terminal?.step(step),
      approve: guided
        ? async (plan: string, id: string) => {
            terminal?.finish()
            console.log(plan)
            return approveDeletion(id)
          }
        : undefined,
      api: client,
      note: progress,
      gateway: { confirm: confirmGateway },
    })
    if (guided && 'problem' in result.data) {
      terminal?.finish(false)
      console.error(result.text)
      process.exitCode = 1
      return
    }
    print(result.data, result.text)
  })
apply(cli.command('backup <server>'))
  .description(text.backup)
  .option('--file <path>', text.backupFile)
  .option('--no-save', text.noSave)
  .option('--snapshot <name>', text.snapshot)
  .option('--snapshot-class <name>', text.snapshotClass)
  .action(async (server, o) => {
    if (o.snapshot || o.snapshotClass) {
      if (o.file || !o.save) throw Error(messages.world.snapshotOnly)
      return report(await storage('backup', server, o), storageReport)
    }
    const result = await backupWorld(home(), server, o, { api: client, note: progress })
    print(result.data, result.text)
  })
apply(cli.command('restore <server>'))
  .description(text.restore)
  .option('--file <path>', text.restoreFile)
  .option('--from <server>', text.from)
  .option('--with-settings', text.withSettings)
  .option('--snapshot <name>', text.snapshot)
  .option('--claim <name>', text.claim)
  .action(async (server, o) => {
    if (o.snapshot || o.claim) {
      if (o.file || o.from || o.withSettings) throw Error(messages.world.snapshotOnly)
      return report(await storage('restore', server, o), storageReport)
    }
    if (!o.file) throw Error(messages.world.choose)
    const result = await restoreWorld(home(), server, o, { api: client, note: progress })
    print(result.data, result.text)
  })

cli
  .command('lab')
  .description(text.lab)
  .addHelpText('after', '\n' + exercises.join('\n'))
  .action(function () {
    this.help()
  })
// inventory-pool.ts is copied from the cluster's validator, which writes English logs.
const shared = 'Invalid or conflicting resource binding'
try {
  if (process.argv[2] === 'lab' && process.argv[3] && !process.argv[3].startsWith('-'))
    await lab(process.argv[3], process.argv.slice(4))
  else if (process.argv.length === 2 && interactive()) {
    const args = await menu(cli)
    if (args) await cli.parseAsync(args, { from: 'user' })
  } else await cli.parseAsync()
  terminal?.finish(!process.exitCode)
} catch (error) {
  terminal?.finish(false)
  const message =
    error instanceof Error && error.constructor === Error && !('code' in error)
      ? error.message === shared
        ? messages.provisioning.binding
        : error.message
      : messages.cli.failed
  console.error(
    cli.opts().json ? JSON.stringify({ error: message }) : message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' '),
  )
  process.exitCode = 1
}
