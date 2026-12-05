// DRAFT DefiLlama TVL adapter for A Few Pools (Koinos). Not used by the site.
// Goes in DefiLlama-Adapters as projects/afewpools/index.js. Koinos is not a DefiLlama chain yet, so the
// pull request must also add "koinos" to projects/helper/chains.json (see ../README.md in this folder).
// Reads each pool's reserves straight from the pool contract (read-only RPC call get_pool); no API of ours.
const { post } = require('../helper/http')

const RPC = 'https://api.koinos.io'
const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR' // A Few Pools pool contract (constant-product pools, many pairs)
const GET_POOL = 1544779537 // entry point of get_pool(pair_arguments) -> pool_object

// tokens with a CoinGecko price; pools are counted by these sides only (other tokens add nothing)
const TOKENS = {
  '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK': { cg: 'koinos', dec: 8 }, // KOIN
  '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh': { cg: 'tether', dec: 8 }, // vUSDT (Vortex bridge)
  '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj': { cg: 'usd-coin', dec: 8 }, // vUSDC (Vortex bridge)
  '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG': { cg: 'ethereum', dec: 8 }, // vETH (Vortex bridge)
}
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh'
const VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG'
const UP = '17t977jJZ7DYKPQsjqtStbpvmde1DditXW'
const PAIRS = [
  [KOIN, VETH], [KOIN, VUSDT], [KOIN, VUSDC], [VETH, VUSDT], [VETH, VUSDC], [VUSDT, VUSDC], [UP, KOIN],
]

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
function b58decode(s) {
  let n = 0n
  for (const c of s) n = n * 58n + BigInt(B58.indexOf(c))
  const out = []
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n }
  for (const c of s) { if (c !== '1') break; out.unshift(0) }
  return Buffer.from(out)
}
function b58encode(buf) {
  let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0')), s = ''
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n }
  for (const x of buf) { if (x !== 0) break; s = '1' + s }
  return s
}
// minimal protobuf reader: field number -> varint (BigInt) or bytes
function readProto(buf) {
  const o = {}
  let i = 0
  const varint = () => { let r = 0n, sh = 0n, b; do { b = buf[i++]; r |= BigInt(b & 127) << sh; sh += 7n } while (b & 128); return r }
  while (i < buf.length) {
    const key = Number(varint()), f = key >> 3, t = key & 7
    if (t === 0) o[f] = varint()
    else if (t === 2) { const len = Number(varint()); o[f] = buf.subarray(i, i + len); i += len }
    else break
  }
  return o
}
function pairArgs(a, b) {
  const A = b58decode(a), B = b58decode(b)
  return Buffer.concat([Buffer.from([0x0a, A.length]), A, Buffer.from([0x12, B.length]), B]).toString('base64url')
}
// pool_object: 1 exists, 2 token_a, 3 token_b, 4 reserve_a, 5 reserve_b, ...
function decodePool(resultB64) {
  const d = readProto(Buffer.from(resultB64 || '', 'base64url'))
  if (!d[1] || !d[2] || !d[3]) return null
  return { a: b58encode(d[2]), b: b58encode(d[3]), ra: d[4] || 0n, rb: d[5] || 0n }
}

async function tvl(api) {
  for (const [a, b] of PAIRS) {
    const res = await post(RPC, { jsonrpc: '2.0', id: 1, method: 'chain.read_contract', params: { contract_id: POOL, entry_point: GET_POOL, args: pairArgs(a, b) } })
    if (res.error) throw new Error(res.error.message)
    const pool = decodePool(res.result && res.result.result)
    if (!pool) continue
    for (const [tok, raw] of [[pool.a, pool.ra], [pool.b, pool.rb]]) {
      const t = TOKENS[tok]
      if (t) api.addCGToken(t.cg, Number(raw) / 10 ** t.dec)
    }
  }
}

module.exports = {
  timetravel: false,
  methodology: 'TVL is the tokens held in every A Few Pools liquidity pool on Koinos, read from the pool contract (get_pool). Only KOIN, vUSDT, vUSDC and vETH are counted.',
  koinos: { tvl },
}
