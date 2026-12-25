import { describe, expect, it, vi } from 'vitest'
import { murmur3, playerId, steamId } from '../src/steam.js'

const number = '76561198000000001'
const never = (() => {
  throw Error('no request expected')
}) as unknown as typeof fetch

describe('the ID of a player', () => {
  it('is a MurmurHash3 as in the reference', () => {
    expect(murmur3(Buffer.from(''))).toBe(0n)
    expect(murmur3(Buffer.from('hello'))).toBe(0xcbd8a7b341bd9b02n)
    expect(murmur3(Buffer.from('The quick brown fox jumps over the lazy dog'))).toBe(0xe34bbc7bbc071b6cn)
  })
  // From another implementation, which gave the ID that a real server had recorded for a real account.
  it.each([
    [number, '18285086660854428731'],
    ['76561198000000002', '447752407934587527'],
    ['76561198000000003', '2110853871132492978'],
  ])('comes from the number %s', (steam, id) => expect(playerId(steam)).toBe(id))
})

describe('the Steam profile', () => {
  it.each([
    number,
    ` ${number}\n`,
    `https://steamcommunity.com/profiles/${number}`,
    `https://steamcommunity.com/profiles/${number}/`,
    `http://www.steamcommunity.com/profiles/${number}/games/?tab=all`,
    `steamcommunity.com/profiles/${number}?l=koreana`,
  ])('accepts %j without a request', async (profile) => expect(await steamId(profile, never)).toBe(number))

  it.each([
    '',
    '나',
    'Player',
    '7656119800000000',
    '765611980000000011',
    '76561197960265728',
    '76561202255233024',
    '18285086660854428731',
    `https://steamcommunity.com.example.org/profiles/${number}`,
    `https://example.org/profiles/${number}`,
    `https://steamcommunity.com/groups/${number}`,
    'https://steamcommunity.com/profiles/Player',
    `${number}; reboot`,
  ])('refuses %j', async (profile) =>
    expect(steamId(profile, never)).rejects.toThrow(/17-digit number or the URL/),
  )

  it('asks Steam for the number of a custom URL', async () => {
    const get = vi.fn(async () => new Response(`<profile><steamID64>${number}</steamID64></profile>`))
    expect(await steamId('https://steamcommunity.com/id/some_player/', get)).toBe(number)
    expect(get.mock.calls).toMatchObject([['https://steamcommunity.com/id/some_player/?xml=1', {}]])
  })
  it.each([
    async () => new Response('<response><error>The specified profile could not be found.</error></response>'),
    async () => new Response(`<steamID64>${number}</steamID64>`, { status: 500 }),
    async () => {
      throw Error('offline')
    },
  ])('names the profile that it could not find', async (get) =>
    expect(steamId('steamcommunity.com/id/nobody', get)).rejects.toThrow(/steamcommunity\.com\/id\/nobody/),
  )
})
