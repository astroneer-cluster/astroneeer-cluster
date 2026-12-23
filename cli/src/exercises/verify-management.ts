import { Command } from 'commander'
import { Management, addCredentials, type Credentials } from './management-client.js'

export async function main(argv: string[]) {
  const args = addCredentials(new Command().name('verify-management'))
    .option('--address <ip>', 'Optional connection address for a local port forward')
    .option('--port <number>', 'HTTPS port', Number, 443)
    .option('--second-unavailable', 'Expect the second checker to be unavailable')
    .parse(argv, { from: 'user' })
    .opts<Credentials & { address?: string; port: number; secondUnavailable?: boolean }>()
  const client = new Management(args, args.address, args.port)
  async function check(server: string, expected: number, token?: string, headers?: Record<string, string>) {
    const [data] = await client.request('GET', `/api/${server}/status`, expected, token, undefined, headers)
    if (expected === 200 && data?.server_id !== server) throw Error('Incorrect server identity for ' + server)
  }
  await check('factory', 401)
  await check('factory', 200, client.viewer)
  await check('second', 403, client.viewer, { 'X-Astro-Actor': 'operator', 'X-Astro-Permission': 'operate' })
  await check('unregistered', 404, client.operator)
  await check('second', args.secondUnavailable ? 503 : 200, client.operator)
  await check('factory', 200, client.operator)
  console.log('HTTPS authentication, grants and server isolation verified.')
}
