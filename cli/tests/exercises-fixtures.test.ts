import { it, expect } from 'vitest'
import { createSocket } from 'node:dgram'
import { createConnection, createServer } from 'node:net'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { serve } from '../../scripts/k3s/provisioning-game/game.ts'
import { certificates } from '../../scripts/k3s/checker-health/verify.ts'
import { probe } from '../src/exercises/verify-relay.js'

it('generates independent server and client trust roots for checker verification', () => {
  const dir = mkdtempSync(join(tmpdir(), 'checker-test-'))
  try {
    certificates(dir)
    const cert = (name: string) => new X509Certificate(readFileSync(join(dir, name + '.crt')))
    expect(cert('checker').checkHost('factory-checker.astro-servers.svc')).toBe(
      'factory-checker.astro-servers.svc',
    )
    expect(cert('checker').verify(cert('server-ca').publicKey)).toBe(true)
    expect(cert('router').verify(cert('client-ca').publicKey)).toBe(true)
    expect(cert('other').verify(cert('client-ca').publicKey)).toBe(false)
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
})
it('echoes the world over UDP, authenticates RCON on loopback and rejects another world claim', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'world-test-'))
  const ip = '127.0.0.1'
  const tcp = createServer().listen(0, ip)
  await once(tcp, 'listening')
  const udp = createSocket('udp4').bind(0, ip)
  await once(udp, 'listening')
  const port = udp.address().port
  const address = tcp.address()
  if (!address || typeof address === 'string') throw Error('missing port')
  const rconPort = address.port
  await Promise.all([
    new Promise<void>((resolve) => udp.close(resolve)),
    new Promise<void>((resolve) => tcp.close(() => resolve())),
  ])
  try {
    const config = join(dir, 'Config/WindowsServer')
    mkdirSync(config, { recursive: true })
    writeFileSync(join(config, 'Engine.ini'), '\ufeff[URL]\nPort=' + port + '\n')
    const setPassword = (password: string) =>
      writeFileSync(
        join(config, 'AstroServerSettings.ini'),
        '[/Script/Astro.AstroServerSettings]\nConsolePort=' +
          rconPort +
          '\nConsolePassword=' +
          password +
          '\n',
      )
    setPassword('')
    await expect(serve(dir, 'factory', ip)).rejects.toThrow(/password/)
    setPassword('mock=secret')
    const close = await serve(dir, 'factory', ip)
    try {
      await probe([['factory', [ip, port]]])
      const socket = createConnection(rconPort, ip)
      socket.write('mock=secret\nDSServerStatistics\n')
      const [reply] = await once(socket, 'data')
      expect(JSON.parse(reply.toString())).toMatchObject({ saveGameName: 'factory', serverName: 'factory' })
      socket.destroy()
      const wrong = createConnection(rconPort, ip)
      wrong.write('other\nDSServerStatistics\n')
      const response = await Promise.race([
        once(wrong, 'data').then(() => false),
        once(wrong, 'end').then(() => true),
      ])
      expect(response).toBe(true)
    } finally {
      await close()
    }
    await expect(serve(dir, 'second', ip)).rejects.toThrow(/claim/)
    expect(readFileSync(join(dir, 'mock-world.txt'), 'utf8')).toBe('factory')
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
})
