import type { Command, Option } from 'commander'
import { createInterface } from 'node:readline'
import { language } from './language.js'
import { catalogs } from './messages/index.js'
import { quoted } from './world-server.js'

const back = Symbol('back')
const quit = Symbol('quit')
const help = Symbol('help')
type Control = typeof back | typeof quit | typeof help
type Entry = { name: string; description: string }
type Read = (prompt: string) => Promise<string | undefined>

function pick<T extends Entry>(items: T[], answer: string) {
  return items.find((entry, i) => answer === entry.name || answer === String(i + 1))
}

function line(item: Entry, i: number) {
  return `  ${i + 1}. ${item.name}${item.description ? '  ' + item.description : ''}`
}

function visible(cmd: Command) {
  return cmd
    .createHelp()
    .visibleCommands(cmd)
    .filter((sub) => !['lab', 'help'].includes(sub.name()))
}

function options(cmd: Command) {
  return cmd
    .createHelp()
    .visibleOptions(cmd)
    .filter((opt) => {
      if (opt.long === '--help') return false
      // A certificate key is a file path. Do not solicit raw credentials or API retry keys.
      if (opt.long === '--key' && !opt.flags.includes('<path>')) return false
      // Deletion has a dedicated confirmation after its live preview.
      if (cmd.name() === 'delete' && ['--apply', '--maintenance', '--confirm'].includes(opt.long ?? ''))
        return false
      return true
    })
}

function field(opt: Option) {
  return { name: opt.long ?? opt.flags, description: opt.description, opt }
}

async function collect(cmd: Command, read: Read, write: (text: string) => void): Promise<string[] | Control> {
  const ui = catalogs[language()].cli.menu
  const args: string[] = []
  const flags = new Map<Option, string[]>()
  const available = options(cmd)

  async function value(prompt: string, required: boolean, choices?: string[]) {
    const entries = choices?.map((name) => ({ name, description: '' }))
    if (entries) write(entries.map(line).join('\n'))
    for (;;) {
      const response = await read(prompt + ' · ' + ui.value + (required ? '' : ' · ' + ui.skip))
      if (response === undefined || response === ':quit') return quit
      if (response === ':back') return back
      if (response === '?') return help
      if (!response && !required) return ''
      const input = entries ? pick(entries, response)?.name : response
      // Never let a positional value be parsed as a new option or render a control sequence.
      if (input && !input.startsWith('-') && !/[\p{Cc}\p{Cf}]/u.test(input)) return input
      write(ui.invalid)
    }
  }

  for (const arg of cmd.registeredArguments) {
    const input = await value(arg.name(), arg.required, arg.argChoices)
    if (typeof input !== 'string') return input
    if (input) args.push(input)
  }
  async function add(opt: Option) {
    const flag = opt.long ?? opt.flags
    const values = [flag]
    if (opt.required || opt.optional) {
      const input = await value(opt.flags, opt.required, opt.argChoices)
      if (typeof input !== 'string') return input
      if (input) values.push(input)
    }
    flags.set(opt, values)
  }
  for (const opt of available.filter((o) => o.mandatory)) {
    const action = await add(opt)
    if (action) return action
  }
  async function choose(methods: Entry[], defaultFirst = false) {
    write(methods.map(line).join('\n'))
    for (;;) {
      const answer = await read(ui.select + (defaultFirst ? ' · Enter = 1' : ''))
      if (answer === undefined || answer === 'q') return quit
      if (answer === '0') return back
      if (answer === '?') return help
      const method = pick(methods, defaultFirst && !answer ? '1' : answer)
      if (method) return method
      write(ui.invalid)
    }
  }

  let optional = available.filter((o) => !o.mandatory)
  const context = optional.find((o) => o.long === '--context')
  if (cmd.name() === 'create' && context) {
    const methods = [
      { name: ui.installed, description: '--context' },
      { name: ui.register, description: '' },
    ]
    const method = await choose(methods)
    if (typeof method === 'symbol') return method
    if (method === methods[0]) {
      const action = await add(context)
      if (action) return action
      return [...args, ...flags.get(context)!]
    }
    optional = optional.filter((o) => o !== context)
  }

  // The CLI accepts either an archive or a CSI snapshot, never a mixture.
  if (cmd.name() === 'restore' || cmd.name() === 'backup') {
    const backup = cmd.name() === 'backup'
    const file = optional.find((o) => o.long === '--file')
    const snapshot = optional.find((o) => o.long === '--snapshot')
    const companion = optional.find((o) => o.long === (backup ? '--snapshot-class' : '--claim'))
    if (file && snapshot && companion) {
      const methods = [field(file), field(snapshot)]
      const method = await choose(methods, backup)
      if (typeof method === 'symbol') return method
      if (method === methods[1]) {
        for (const opt of [snapshot, companion]) {
          const action = await add(opt)
          if (action) return action
        }
        optional = optional.filter((o) => o.long === '--apply')
      } else {
        if (!backup) {
          const action = await add(file)
          if (action) return action
        }
        optional = optional.filter((o) => o !== snapshot && o !== companion && (backup || o !== file))
      }
    }
  }

  const wait = optional.find((o) => o.long === '--wait')
  if (wait) await add(wait)
  const items = optional.map(field)
  while (items.length) {
    write(ui.options)
    write(items.map((item, i) => (flags.has(item.opt) ? '✓' : ' ') + line(item, i)).join('\n'))
    const answer = await read(ui.select + ' · ' + ui.optional)
    if (answer === undefined || answer === 'q') return quit
    if (answer === '0') return back
    if (answer === '?') return help
    if (!answer) break
    const selected = pick(items, answer)
    if (!selected) {
      write(ui.invalid)
      continue
    }
    if (flags.delete(selected.opt)) continue
    const action = await add(selected.opt)
    if (action === quit || action === help) return action
  }
  return [...args, ...Array.from(flags.values()).flat()]
}

/** Select one operation. Only the existing Commander parser may execute the resulting arguments. */
export async function menu(cli: Command): Promise<string[] | undefined> {
  const ui = catalogs[language()].cli.menu
  const output = process.stderr
  const rl = createInterface({ input: process.stdin, output })
  let interrupted = false
  rl.on('SIGINT', () => {
    interrupted = true
    rl.close()
  })
  const lines = rl[Symbol.asyncIterator]()
  const write = (text: string) => output.write(text + '\n')
  const read: Read = async (prompt) => {
    output.write(prompt + ' > ')
    const next = await lines.next()
    return next.done || interrupted ? undefined : next.value.trim()
  }
  let current = cli
  let page = 0
  const path: string[] = []
  try {
    for (;;) {
      const commands = visible(current)
      const items = commands.map((cmd) => ({ name: cmd.name(), description: cmd.description(), cmd }))
      const size = Math.max(5, (output.rows || 24) - 5)
      const pages = Math.ceil(items.length / size)
      page = Math.min(page, Math.max(0, pages - 1))
      const start = page * size
      const heading = [cli.name(), ...path].join(' ') + ' · ' + ui.commands
      write(heading + (pages > 1 ? ' ' + (page + 1) + '/' + pages : ''))
      write(
        items
          .slice(start, start + size)
          .map((item, i) => line(item, i + start))
          .join('\n'),
      )
      const answer = await read(ui.select + (pages > 1 ? ' · ' + ui.next : ''))
      if (pages > 1 && (answer === '>' || answer === '<')) {
        page = (page + (answer === '>' ? 1 : -1) + pages) % pages
        continue
      }
      if (answer === undefined || answer === 'q') return
      if (answer === '?') return [...path, '--help']
      if (answer === '0') {
        if (!current.parent) return
        path.pop()
        current = current.parent
        page = 0
        continue
      }
      const choice = pick(items, answer)
      if (!choice) {
        write(ui.invalid)
        continue
      }
      const next = [...path, choice.name]
      if (visible(choice.cmd).length) {
        current = choice.cmd
        path.push(choice.name)
        page = 0
        continue
      }
      write([cli.name(), ...next].join(' ') + (choice.description ? ' · ' + choice.description : ''))
      const args = await collect(choice.cmd, read, write)
      if (args === back) continue
      if (args === help) return [...next, '--help']
      if (args === quit) return
      const argv = [...next, ...args]
      write([cli.name(), ...argv].map(quoted).join(' '))
      if (/^y(es)?$/i.test((await read(ui.run)) ?? '')) return argv
      return
    }
  } finally {
    rl.close()
  }
}
