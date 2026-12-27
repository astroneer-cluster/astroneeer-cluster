import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { checkServerIdentity, connect } from 'node:tls'
import { current } from './profile.js'
import { forwardedIngress } from './forward-ingress.js'
import { messages } from './messages/index.js'
import type { Kubectl } from './world-pod.js'

function fingerprint(host: string, port: number, name: string, ca?: Buffer) {
  return new Promise<string>((resolve, reject) => {
    const socket = connect({
      host,
      port,
      ca,
      rejectUnauthorized: true,
      servername: isIP(name) ? undefined : name,
      checkServerIdentity: (_, cert) => checkServerIdentity(name, cert),
    })
    const timer = setTimeout(() => socket.destroy(Error(messages.deletion.unsafe)), 5000)
    socket.once('close', () => clearTimeout(timer))
    socket.once('error', reject)
    socket.once('close', () => reject(Error(messages.deletion.unsafe)))
    socket.once('secureConnect', () => {
      const cert = socket.getPeerX509Certificate()
      resolve(cert?.fingerprint256 ?? '')
      socket.destroy()
    })
  })
}

export async function verifyEndpoint(origin: URL, port: number, ca?: Buffer, read = fingerprint) {
  const name = origin.hostname.replace(/^\[|\]$/g, '')
  const [expected, actual] = await Promise.all([
    read(name, Number(origin.port || 443), name, ca),
    read('127.0.0.1', port, name, ca),
  ])
  if (!expected || expected !== actual) throw Error(messages.deletion.unsafe)
}

// Different K3s installations may share the same host name. Compare authenticated leaf
// certificates without reading Kubernetes Secrets or sending API credentials through the tunnel.
export async function verifyProfile(home: string, context: string, _run: Kubectl) {
  try {
    const config = current(home)
    const ca = config.ca ? readFileSync(config.ca) : undefined
    await forwardedIngress(['kubectl', '--context', context], (port) =>
      verifyEndpoint(new URL(config.url), port, ca),
    )
  } catch {
    throw Error(messages.deletion.unsafe)
  }
}
