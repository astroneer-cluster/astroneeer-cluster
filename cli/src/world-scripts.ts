// These scripts run in the helper Pod, which has the image of Node.js on Debian. They get every path as an argument.

/**
 * Archives FOLDER/world below ROOT and prints the SHA-256 and the size of the archive. A game can write while the
 * archive is made, so the list of saves must stay the same from two seconds before until the archive is complete.
 */
export const packScript = `
set -eu
root=$1 folder=$2 archive=$3 error='no world'
cd "$root"
saves() { if [ -d "$folder/world/SaveGames" ]; then ls -ln --time-style=full-iso "$folder/world/SaveGames"; fi; }
for attempt in 1 2 3 4 5; do
  [ -d "$folder/world" ] || break
  before=$(saves)
  sleep 2
  if error=$(tar --anchored --exclude="$folder/world/Logs" -cz "$folder/world" 2>&1 > "$archive"); then
    error='the game keeps saving'
    if [ "$before" = "$(saves)" ]; then
      echo "$(sha256sum < "$archive" | cut -d ' ' -f 1) $(wc -c < "$archive")"
      exit 0
    fi
  fi
done
echo "$error"
exit 1
`

/** Stores SIZE bytes from the input in FILE and prints their SHA-256. */
export const receiveScript = `
set -eu
error=$(head -c "$1" 2>&1 > "$2") || { echo "$error"; exit 1; }
sha256sum < "$2" | cut -d ' ' -f 1
`

/**
 * Changes the settings of the game as text and keeps their encoding and every other byte. A line starts after a
 * carriage return or a line feed only, not after the other line ends of JavaScript, which a name can have.
 */
const settingsTools = `
function edit(raw, change) {
  const mark = raw.subarray(0, 2).toString('hex')
  const wide = mark === 'fffe' || mark === 'feff'
  if (mark === 'feff') raw.swap16()
  // Latin-1 keeps every byte of a UTF-8 file.
  const text = raw.toString(wide ? 'utf16le' : 'latin1')
  const result = change(text, (value) => (wide ? value : Buffer.from(value).toString('latin1')))
  const data = Buffer.from(result, wide ? 'utf16le' : 'latin1')
  return mark === 'feff' ? data.swap16() : data
}
function add(text, value) {
  const section = /(?<![^\\r\\n])[^\\[\\r\\n]*\\[\\/Script\\/Astro\\.AstroServerSettings\\][^\\r\\n]*/i
  return section.test(text)
    ? text.replace(section, (head) => head + '\\r\\n' + value)
    : text + '\\r\\n[/Script/Astro.AstroServerSettings]\\r\\n' + value + '\\r\\n'
}
`

/** Finishes or undoes a replacement that was interrupted, so that the world has one complete save folder. */
export const prepareScript = `
const fs = require('node:fs')
const { join } = require('node:path')
const [root] = process.argv.slice(1)
const saves = join(root, 'world', 'SaveGames'), work = join(root, '.astroctl-restore')
const previous = join(work, 'previous')
if (!fs.existsSync(saves) && fs.existsSync(previous)) fs.renameSync(previous, saves)
fs.rmSync(work, { recursive: true, force: true })
`

const shared = `
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const { join } = require('node:path')
const [root, upload, length] = process.argv.slice(1)
const world = join(root, 'world'), saves = join(world, 'SaveGames'), work = join(root, '.astroctl-restore')
const next = join(work, 'next'), previous = join(work, 'previous'), patched = join(work, 'settings')
const settings = join(world, 'Config', 'WindowsServer', 'AstroServerSettings.ini')
function finish(state, error) {
  try { if (state !== 'staged') fs.rmSync(work, { recursive: true, force: true }) } catch {}
  console.log(JSON.stringify({ state, reason: error ? error.code || error.message : '' }))
  process.exit(error ? 3 : 0)
}
`

/**
 * Writes the uploaded saves and the settings with the active save next to the world and checks them. The world
 * itself stays as it is. The result of this script and the next one is one line of JSON.
 */
export const stageScript = `${shared}${settingsTools}function look(path, kind) {
  const found = fs.lstatSync(path, { throwIfNoEntry: false })
  if (found && !found[kind]()) throw Error('unexpected_file_type')
  return found
}
function own(path, like, mode) {
  fs.chownSync(path, like.uid, like.gid)
  fs.chmodSync(path, mode)
}
function sync(path) {
  const file = fs.openSync(path, 'r+')
  try { fs.fsyncSync(file) } finally { fs.closeSync(file) }
}
function select(raw, name) {
  return edit(raw, (text, encode) => {
    const value = 'ActiveSaveFileDescriptiveName=' + encode(name)
    const line = /(?<![^\\r\\n])[ \\t]*ActiveSaveFileDescriptiveName[ \\t]*=[^\\r\\n]*/gi
    return line.test(text) ? text.replace(line, () => value) : add(text, value)
  })
}

try {
  const like = look(saves, 'isDirectory') || look(world, 'isDirectory')
  const old = look(settings, 'isFile')
  if (!like || !old) throw Error('settings_missing')
  const input = fs.openSync(upload, 'r')
  const head = Buffer.alloc(Number(length))
  fs.readSync(input, head)
  const list = JSON.parse(head)
  fs.mkdirSync(work)
  fs.mkdirSync(next)
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  for (const save of list.saves) {
    const path = join(next, save.file), hash = createHash('sha256')
    const output = fs.openSync(path, 'wx')
    for (let left = save.size; left > 0; ) {
      const count = fs.readSync(input, buffer, 0, Math.min(left, buffer.length))
      if (!count) throw Error('incomplete_upload')
      hash.update(buffer.subarray(0, count))
      fs.writeFileSync(output, buffer.subarray(0, count))
      left -= count
    }
    fs.closeSync(output)
    if (hash.digest('hex') !== save.sha256) throw Error('checksum_mismatch')
    own(path, like, 0o664)
    sync(path)
  }
  own(next, like, like.mode & 0o7777)
  const chosen = list.settings ? Buffer.from(list.settings, 'base64') : fs.readFileSync(settings)
  fs.writeFileSync(patched, select(chosen, list.active))
  own(patched, old, old.mode & 0o7777)
  sync(patched)
} catch (error) {
  finish('unchanged', error)
}
finish('staged')
`

/** Puts the staged saves and settings in place with three renames and undoes them when one fails. */
export const commitScript = `${shared}
const done = []
function move(from, to) {
  fs.renameSync(from, to)
  done.unshift([to, from])
}
try {
  if (fs.existsSync(saves)) move(saves, previous)
  move(next, saves)
  move(patched, settings)
} catch (error) {
  for (const [from, to] of done) fs.renameSync(from, to)
  finish('unchanged', error)
}
finish('restored')
`

/**
 * Gives a player a category in the settings of a stopped server. The names in an entry come from the players, so
 * look for the fields outside of the quotes only. One rename puts the new file in place.
 */
export const categoryScript = `${settingsTools}
const fs = require('node:fs')
const { join } = require('node:path')
const [root, id, category] = process.argv.slice(1)
const settings = join(root, 'world', 'Config', 'WindowsServer', 'AstroServerSettings.ini')
const prefix = '.astroctl-settings-', work = join(root, prefix + require('node:crypto').randomUUID())
const field = /(\\w+)=("(?:\\\\.|[^"\\\\])*"|[^,()]*)/g
function finish(state, error) {
  try { fs.rmSync(work, { force: true }) } catch {}
  console.log(JSON.stringify({ state, reason: error ? error.code || error.message : '' }))
  process.exit(error ? 3 : 0)
}
let state = 'same'
try {
  const old = fs.lstatSync(settings, { throwIfNoEntry: false })
  if (!old || !old.isFile()) throw Error('settings_missing')
  const raw = fs.readFileSync(settings)
  const data = edit(Buffer.from(raw), (text) => {
    let known = false, owner = false
    const result = text.replace(/(?<![^\\r\\n])[ \\t]*PlayerProperties[ \\t]*=[^\\r\\n]*/gi, (line) => {
      const fields = Object.fromEntries([...line.matchAll(field)].map(([, name, value]) => [name, value]))
      if (fields.PlayerGuid !== '"' + id + '"') return line
      known = true
      if (fields.PlayerCategory === 'Owner') owner = true
      // Taking the rights of an admin must not lift a ban or change the list of allowed players.
      if (category !== 'Admin' && fields.PlayerCategory !== 'Admin') return line
      if (!('PlayerCategory' in fields)) return line.replace('(', '(PlayerCategory=' + category + ',')
      return line.replace(field, (all, name) => (name === 'PlayerCategory' ? name + '=' + category : all))
    })
    if (owner) finish('owner')
    if (known || category !== 'Admin') return result
    const entry = '(PlayerFirstJoinName="",PlayerCategory=Admin,PlayerGuid="' + id + '",PlayerRecentJoinName="")'
    return add(text, 'PlayerProperties=' + entry)
  })
  if (!data.equals(raw)) {
    for (const name of fs.readdirSync(root)) if (name.startsWith(prefix)) fs.rmSync(join(root, name), { force: true })
    const file = fs.openSync(work, 'wx', 0o600)
    fs.writeFileSync(file, data)
    fs.fchownSync(file, old.uid, old.gid)
    fs.fchmodSync(file, old.mode & 0o7777)
    fs.fsyncSync(file)
    fs.closeSync(file)
    fs.renameSync(work, settings)
    state = 'changed'
  }
} catch (error) {
  finish('unchanged', error)
}
finish(state)
`
