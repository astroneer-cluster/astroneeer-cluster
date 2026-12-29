import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assets } from './assets.js'
import { serverId } from './contract.js'
import { context } from './deploy.js'
import { language } from './language.js'
import { messages } from './messages/index.js'

export function addServer(home: string, server: string, name: string) {
  if (process.platform !== 'linux' || !process.stdin.isTTY || !process.stdout.isTTY)
    throw Error(messages.cli.createInteractive)
  if (home !== join(homedir(), '.astroneer') || !existsSync(join(home, 'setup/servers.env')))
    throw Error(messages.cli.createSite)

  const args = [
    join(assets, 'scripts/k3s/ubuntu-setup.sh'),
    '--add-server',
    serverId(server),
    '--context',
    context(name),
  ]
  // The installer calls astroctl again. Use this package even when invoked by an absolute path or npm exec.
  const bin = mkdtempSync(join(tmpdir(), 'astroctl-create-'))
  try {
    writeFileSync(join(bin, 'astroctl'), '#!/bin/sh\nexec "$ASTROCTL_NODE" "$ASTROCTL_ENTRY" "$@"\n', {
      mode: 0o700,
      flag: 'wx',
    })
    const result = spawnSync('/bin/bash', args, {
      stdio: 'inherit',
      env: {
        ...process.env,
        ASTROCTL_LANG: language(),
        ASTROCTL_NODE: process.execPath,
        ASTROCTL_ENTRY: fileURLToPath(new URL('./index.js', import.meta.url)),
        PATH: bin + delimiter + process.env.PATH,
      },
    })
    if (result.error) throw result.error
    if (result.status !== 0) process.exitCode = result.status ?? 1
  } finally {
    rmSync(bin, { recursive: true, force: true })
  }
}
