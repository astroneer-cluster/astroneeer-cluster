import { expect, it } from 'vitest'
import { verifyEndpoint } from '../src/delete-profile.js'

it('requires the profile and the selected cluster to serve the same verified TLS certificate', async () => {
  const calls: string[] = []
  const read = async (host: string, port: number, name: string) => {
    calls.push(host + ':' + port + ' ' + name)
    return 'same'
  }
  const origin = new URL('https://astro.example.test:8443')
  await verifyEndpoint(origin, 51999, undefined, read)
  expect(calls).toEqual(['astro.example.test:8443 astro.example.test', '127.0.0.1:51999 astro.example.test'])
  await expect(verifyEndpoint(origin, 51999, undefined, async (host) => host)).rejects.toThrow()
  await expect(verifyEndpoint(origin, 51999, undefined, async () => '')).rejects.toThrow()
  await expect(
    verifyEndpoint(origin, 51999, undefined, async () => {
      throw Error('bad TLS')
    }),
  ).rejects.toThrow()
})
