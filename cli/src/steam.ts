import { messages } from './messages/index.js'

/** The accounts of people start here and have a number of 32 bits. */
const first = 76561197960265728n
const isAccount = (text: string) =>
  /^\d{17}$/.test(text) && BigInt(text) > first && BigInt(text) < first + (1n << 32n)

/** Finds the SteamID64 in a number or in the URL of a profile. Only a custom URL needs an answer from Steam. */
export async function steamId(profile: string, get: typeof fetch = fetch) {
  const text = profile.trim()
  const [, kind, name] =
    /^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles|id)\/([\w-]{1,64})(?:[/?#]\S*)?$/i.exec(
      text,
    ) ?? []
  const number = kind?.toLowerCase() === 'id' ? await lookUp(name, get) : (name ?? text)
  if (!isAccount(number)) throw Error(messages.admin.profile)
  return number
}

async function lookUp(name: string, get: typeof fetch) {
  const url = `https://steamcommunity.com/id/${name}`
  try {
    const answer = await get(url + '/?xml=1', { signal: AbortSignal.timeout(10_000) })
    const number = /<steamID64>(\d{17})<\/steamID64>/.exec(answer.ok ? await answer.text() : '')?.[1]
    if (number) return number
  } catch {}
  throw Error(messages.admin.lookup(url))
}

const mask = (1n << 64n) - 1n
const rotate = (x: bigint, by: bigint) => ((x << by) | (x >> (64n - by))) & mask
function mix(k: bigint) {
  k ^= k >> 33n
  k = (k * 0xff51afd7ed558ccdn) & mask
  k ^= k >> 33n
  k = (k * 0xc4ceb9fe1a85ec53n) & mask
  return k ^ (k >> 33n)
}
/** The first half of MurmurHash3 x64 128 with seed 0. */
export function murmur3(data: Buffer) {
  const c1 = 0x87c37b91114253d5n
  const c2 = 0x4cf5ad432745937fn
  const scramble1 = (k: bigint) => (rotate((k * c1) & mask, 31n) * c2) & mask
  const scramble2 = (k: bigint) => (rotate((k * c2) & mask, 33n) * c1) & mask
  let h1 = 0n
  let h2 = 0n
  let at = 0
  for (; at + 16 <= data.length; at += 16) {
    h1 ^= scramble1(data.readBigUInt64LE(at))
    h1 = ((rotate(h1, 27n) + h2) * 5n + 0x52dce729n) & mask
    h2 ^= scramble2(data.readBigUInt64LE(at + 8))
    h2 = ((rotate(h2, 31n) + h1) * 5n + 0x38495ab5n) & mask
  }
  const rest = Buffer.alloc(16)
  data.copy(rest, 0, at)
  h1 ^= scramble1(rest.readBigUInt64LE(0))
  h2 ^= scramble2(rest.readBigUInt64LE(8))
  const size = BigInt(data.length)
  h1 = ((h1 ^ size) + (h2 ^ size)) & mask
  h2 = ((h2 ^ size) + h1) & mask
  return (mix(h1) + mix(h2)) & mask
}

/** The ID that the game gives to a Steam account: a hash of the number as text, with the NUL at its end. */
export const playerId = (steam: string) => String(murmur3(Buffer.from(steam + '\0', 'utf16le')))
