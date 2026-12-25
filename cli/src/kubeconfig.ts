import { accessSync, constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function readable(path: string) {
  try {
    accessSync(path, constants.R_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The kubectl of K3s uses the file of K3s whenever it exists, even if only root can read it, and ignores ~/.kube/config.
 * Returns the file to use instead in exactly that case, so that no command that works reaches another cluster.
 */
export function kubeconfig(
  env: NodeJS.ProcessEnv = process.env,
  own = join(homedir(), '.kube', 'config'),
  k3s = '/etc/rancher/k3s/k3s.yaml',
  can = readable,
) {
  if (env.KUBECONFIG || !existsSync(k3s) || can(k3s) || !can(own)) return undefined
  return own
}
