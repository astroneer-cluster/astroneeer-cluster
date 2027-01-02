import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

export function installationHome(option?: string) {
  const value = option ?? (process.env.ASTRONEER_HOME?.trim() ? process.env.ASTRONEER_HOME : '~/.astroneer')
  if (!value.trim()) return undefined
  return /^~(?:[\\/]|$)/.test(value) ? resolve(homedir(), value.slice(2)) : resolve(value)
}

export function readPrivateFile(path: string, max: number) {
  let fd
  try {
    if (!lstatSync(path).isFile()) return undefined
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const st = fstatSync(fd)
    if (!st.isFile() || st.size > max || (process.getuid && (st.uid !== process.getuid() || st.mode & 0o077)))
      return undefined
    return readFileSync(fd, 'utf8')
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
