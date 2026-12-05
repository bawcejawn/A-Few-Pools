# Listings: where A Few Pools can be found (Roadmap item 23, "Find us on more sites")

Everything here is free. Claude prepares the text and code; **Carl submits** (forms, pull requests to other
projects' repositories, messages). Claude never signs in, posts or submits for him. Checked 2026-12-05.

| # | Place | How it gets listed | What we prepared | Status |
|---|---|---|---|---|
| 1 | koinos.io/ecosystem (official Koinos site) | Pull request to `koinos/koinos-io-website`: one card in `pages/ecosystem.js` + an icon in `public/images/pages/ecosystem/` | `koinos-io-ecosystem.md` | Not sent |
| 2 | docs.koinos.io/resources (official docs, "Ecosystem platforms": KoinDX, KoinCity, Kollection) | Pull request to `koinos/koinos-docs`, file `docs/resources/index.md` ("Edit this page" link) | `koinos-docs-resources.md` | Not sent |
| 3 | KoinosScan "Liquidity" page (lists 144 KoinDX pools on Koinos, none of ours) and its GeckoTerminal adapter | GitHub issue on `interfecto/koinosscan` (their open-source tools; the `koindx-gt-adapter` feeds GeckoTerminal) | Issue text in the guide; our events are listed below | Not sent |
| 4 | DefiLlama (TVL tracker) | Pull request to `DefiLlama/DefiLlama-Adapters`. Koinos is not a DefiLlama chain yet, so the same PR adds `koinos` to `projects/helper/chains.json` | `defillama/afewpools/index.js` (tested in `tests/site/listings.test.js`, live read 2026-12-05 ≈ 45.2k KOIN + 460 vUSDT + 492 vUSDC + 0.19 vETH) | Not sent. TVL is small (≈ $1.7k), so they may wait |
| 5 | Koinos community Telegram (`telegram.koinos.io`) | A message from Carl | Announcement text in the guide | Not sent |
| 6 | Vortex bridge ("swap after bridging" link) | A message to the Vortex team | Message + link format in the guide | Not sent |

Not worth it now: **DexScreener** adds whole chains only with "substantial liquidity and daily trading volume" (Koinos
is not on it); **GeckoTerminal** has no Koinos network yet, and #3 is the realistic path to it; **CoinGecko /
CoinMarketCap** exchange pages come after GeckoTerminal; **Kondor** has no app directory inside the wallet; the
`awesome-koinos` list on GitHub is years out of date. Never pay for a listing, "fast pass" or "enhanced token info".

## Data any tracker can use (no API key, no sign-in)

- **Daily summary JSON:** `https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/summary.json` (written by
  `scripts/pool-stats.mjs` + `scripts/pool-summary.mjs` in the existing daily "Pool stats" run; no new runs).
- **On chain:** pool contract `17JXKTCKbhAemkUnU7414frEXBj2X6DebR`, read-only `get_pool` (entry point `1544779537`,
  args `token_a` = field 1, `token_b` = field 2). One contract holds every pair.
- **Events** (for indexers such as a GeckoTerminal adapter): `pool.swap_event` (from, token_in, token_out, amount_in,
  amount_out, fee, owner_fee), `pool.sync_event` (token_a, token_b, reserve_a, reserve_b: reserves after the change),
  `pool.liquidity_event` (account, token_a, token_b, amount_a, amount_b, shares, added), `pool.pool_created_event`.
  Field numbers: `contracts/pool/assembly/proto/pool.proto`.
- **Facts, descriptions and logos:** https://afewpools.com/press.html

## Licence note

The A Few Pools repository is source-available, not open source (see `LICENSE`). When Carl sends the DefiLlama file
or a card to Koinos' repositories, that one contribution goes out under *their* licence (MIT). That is normal and
covers only the text he sends.
