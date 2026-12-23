import { Command } from 'commander'
import { lookup } from 'node:dns/promises'

type Destination = [string, [string, number]]

// This runs both locally and inside a disposable probe Pod from the compiled JS.
export async function probe(destinations: Destination[], blocked: string[] = []) {
  const { createSocket } = await import('node:dgram')
  const { randomBytes } = await import('node:crypto')
  const client = createSocket('udp4')
  try {
    for (const [server, [address, port]] of destinations) {
      const payload = randomBytes(48)
      const drop = blocked.includes(server)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => (drop ? resolve() : reject(Error('No UDP reply from ' + server))),
          2000,
        )
        client.once('error', reject)
        client.once('message', (reply, source) => {
          clearTimeout(timer)
          if (drop) return reject(Error('Unexpected UDP reply from ' + server))
          const expected = Buffer.concat([Buffer.from(server + ':'), payload])
          if (source.address !== address || source.port !== port || !reply.equals(expected))
            return reject(Error('Incorrect source or payload for ' + server))
          resolve()
        })
        client.send(payload, port, address, (err) => {
          if (err) {
            clearTimeout(timer)
            reject(err)
          }
        })
      }).finally(() => {
        client.removeAllListeners('message')
        client.removeAllListeners('error')
      })
    }
  } finally {
    client.close()
  }
}
export const probeSource = 'const probe = ' + probe.toString() + '\n'

export async function main(argv: string[]) {
  const args = new Command()
    .name('verify-relay')
    .option('--factory-down', 'Expect factory traffic to be dropped')
    .option('--playit', 'Expect factory only from a Playit-labeled Pod')
    .option('--factory-port <number>', 'Factory relay Service UDP port', Number, 8777)
    .option('--shared <service>', 'Service DNS name for a shared test IP on 8777 and 8778')
    .parse(argv, { from: 'user' })
    .opts<{ factoryDown?: boolean; playit?: boolean; factoryPort: number; shared?: string }>()
  if (args.playit && args.factoryDown) throw Error('Choose either --playit or --factory-down')
  if (
    !Number.isInteger(args.factoryPort) ||
    args.factoryPort < 1 ||
    args.factoryPort > 65535 ||
    (args.shared && args.factoryPort !== 8777)
  )
    throw Error('Use a valid factory UDP port with separate Services')
  const blocked = args.playit ? ['second'] : args.factoryDown ? ['factory'] : []
  const destinations: Destination[] = []
  for (const server of ['factory', 'second']) {
    const { address } = await lookup(args.shared || server + '-relay.astro-router.svc', { family: 4 })
    const port = server === 'factory' ? args.factoryPort : args.shared ? 8778 : 8777
    destinations.push([server, [address, port]])
  }
  if (!args.shared && destinations[0][1][0] === destinations[1][1][0])
    throw Error('Expected a distinct ingress IP for each server')
  await Promise.all(Array.from({ length: 4 }, () => probe(destinations, blocked)))
  console.log('Verified private UDP flow isolation, payloads and reply endpoints.')
}
