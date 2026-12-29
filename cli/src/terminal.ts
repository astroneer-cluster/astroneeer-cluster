import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { z } from 'zod'
import type { reads, Receipt, identity } from './contract.js'
import { messages } from './messages/index.js'
import { text } from './help.js'

export function interactive() {
  return !!(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)
}

// Only the active line is redrawn. Never write cursor controls into redirected output.
const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const clean = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
function fit(text: string, columns: number) {
  let line = ''
  let width = 0
  for (const char of text) {
    width +=
      /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff01-\uff60]/u.test(
        char,
      )
        ? 2
        : 1
    if (width >= columns) return line + '…'
    line += char
  }
  return line
}

export class Terminal {
  private current = ''
  private started = 0
  private frame = 0
  private timer?: NodeJS.Timeout

  constructor(
    private readonly output: Writable & { columns?: number } = process.stderr,
    private readonly live = process.env.TERM !== 'dumb',
    private readonly color = !('NO_COLOR' in process.env),
  ) {}

  private elapsed() {
    const seconds = Math.floor((Date.now() - this.started) / 1000)
    const minutes = String(Math.floor(seconds / 60)).padStart(2, '0')
    return minutes + ':' + String(seconds % 60).padStart(2, '0')
  }

  private draw() {
    const time = this.elapsed()
    const columns = this.output.columns || 80
    const label = fit(this.current, columns - time.length - 5)
    const symbol = frames[this.frame++ % frames.length]
    this.output.write('\r\x1b[2K' + symbol + ' ' + label + '  ' + time)
  }

  step(message: string) {
    const label = clean(message)
    if (!label || label === this.current) return
    this.finish()
    this.current = label
    this.started = Date.now()
    if (!this.live || (this.output.columns && this.output.columns < 15)) {
      this.output.write(label + '\n')
      return
    }
    this.draw()
    this.timer = setInterval(() => this.draw(), 125)
    this.timer.unref()
  }

  finish(success = true) {
    if (!this.current) return
    clearInterval(this.timer)
    if (this.timer) {
      const symbol = success ? '✓' : '×'
      const mark = this.color ? (success ? '\x1b[32m' : '\x1b[31m') + symbol + '\x1b[0m' : symbol
      this.output.write('\r\x1b[2K' + mark + ' ' + this.current + '  ' + this.elapsed() + '\n')
    }
    this.timer = undefined
    this.current = ''
  }
}

export async function approveDeletion(
  server: string,
  input: Readable = process.stdin,
  output: Writable = process.stderr,
) {
  const rl = createInterface({ input, output, terminal: input === process.stdin, crlfDelay: Infinity })
  let interrupted = false
  rl.on('SIGINT', () => {
    interrupted = true
    rl.close()
  })
  const lines = rl[Symbol.asyncIterator]()
  try {
    output.write(messages.deletion.approve + ' [y/N] ')
    const answer = await lines.next()
    if (interrupted || answer.done || !/^y(es)?$/i.test(answer.value.trim())) return false
    output.write(messages.deletion.typeId(server) + ' ')
    const id = await lines.next()
    return !interrupted && !id.done && id.value === server
  } finally {
    rl.close()
  }
}

type GameRead = z.infer<(typeof reads)[keyof typeof reads]>
const labels = messages.cli.display

/** Keep the full response available with --json. Only format validated game fields. */
export function gameReport(data: GameRead) {
  if (Array.isArray(data)) {
    return [
      labels.players + '  ' + data.length,
      ...data.map((player) => '  ' + clean(player.name) + '  ' + player.category + '  ' + player.id),
    ].join('\n')
  }
  if ('game_list' in data) {
    return [
      labels.active + '  ' + clean(data.active_save_name ?? '—'),
      ...data.game_list.map((save) => '  ' + clean(save.name) + '  ' + clean(save.date)),
    ].join('\n')
  }
  const history = data.fps_history
  const world = data.world
  const players = (world?.online_players ?? '—') + ' / ' + (world?.max_players ?? '—')
  return [
    data.server_id + '  ' + clean(data.server_name ?? '') + '  ' + labels[data.local.state],
    labels.world + '  ' + clean(world?.name ?? '—'),
    labels.players + '  ' + players,
    'FPS  ' + (data.average_fps ?? '—'),
    ...(history && history.sample_count > 0
      ? [labels.history + '  ' + (history.min_fps ?? '—') + ' / ' + (history.average_fps ?? '—')]
      : []),
    labels.build + '  ' + clean(data.build ?? '—'),
    'UDP  ' + (data.local.udp_bound ? '✓' : '×') + '  RCON  ' + (data.local.rcon_responded ? '✓' : '×'),
    ...(data.local.checked_at ? [labels.checked + '  ' + clean(data.local.checked_at)] : []),
    ...(data.last_saved_at ? [labels.saved + '  ' + data.last_saved_at] : []),
    ...(data.local.reason ? [clean(data.local.reason)] : []),
  ].join('\n')
}

export function operationReport(receipt: Receipt, title = text.operation) {
  const state = messages.api.states[receipt.state]
  const stage = 'stage' in receipt && receipt.stage ? '  ' + clean(receipt.stage) : ''
  const endpoint =
    'endpoint' in receipt && receipt.endpoint ? [receipt.endpoint.ipv4 + ':' + receipt.endpoint.port] : []
  const join = 'external_join' in receipt ? [labels.external + '  ' + clean(receipt.external_join)] : []
  const reason = 'reason' in receipt && receipt.reason ? [clean(receipt.reason)] : []
  const failure = 'error' in receipt && receipt.error ? [clean(receipt.error.code)] : []
  const follow = ['queued', 'running', 'pending', 'dispatching', 'sent'].includes(receipt.state)
    ? [labels.follow, '  astroctl operation ' + receipt.server_id + ' ' + receipt.operation_id + ' --wait']
    : []
  return [
    title + ' · ' + receipt.server_id,
    labels.state + '  ' + state + stage,
    labels.operationId + '  ' + receipt.operation_id,
    ...endpoint,
    ...join,
    ...reason,
    ...failure,
    ...follow,
  ].join('\n')
}

export function accountReport(data: z.infer<typeof identity>) {
  const grants = Object.entries(data.servers).map(([id, access]) => '  ' + id + '  ' + access)
  return [
    labels.actor + '  ' + data.actor,
    labels.clusterPermissions + '  ' + (data.cluster_permissions.join(', ') || labels.none),
    labels.serverPermissions,
    ...(grants.length ? grants : ['  ' + labels.none]),
  ].join('\n')
}
