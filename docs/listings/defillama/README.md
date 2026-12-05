# DefiLlama adapter draft

`afewpools/index.js` is a TVL adapter in DefiLlama's format. It reads our pools from the chain (read-only
`get_pool`), which DefiLlama asks for ("we no longer accept fetch adapters for new projects"). It is tested here by
`tests/site/listings.test.js` against a fake node, and was run once against the live node on 2026-12-05.

## What the pull request to DefiLlama/DefiLlama-Adapters contains

1. New file `projects/afewpools/index.js` = `afewpools/index.js` from this folder, unchanged.
2. In `projects/helper/chains.json`, add the line `"koinos",` in alphabetical order (between `"klaytn"` and `"kopi"`
   on 2026-12-05). Koinos is not a DefiLlama chain yet; their team decides whether to add it.
3. The pull request form (their template), filled in:

| Field | Answer |
|---|---|
| Name | A Few Pools |
| Twitter Link | (Carl's, if any; leave empty if none) |
| Audit links | None |
| Website | https://afewpools.com |
| Logo | https://afewpools.com/img/logo-512.png |
| Current TVL | about $1,700 (see https://raw.githubusercontent.com/bawcejawn/A-Few-Pools/stats/summary.json) |
| Treasury addresses | None |
| Chain | Koinos (new chain: added to helper/chains.json in this PR) |
| Coingecko ID | (empty: A Few Pools has no token) |
| Coinmarketcap ID | (empty) |
| Short description | Liquidity pools and a best-price swap aggregator on Koinos. |
| Token | None |
| Category | Dexs |
| Oracle | None |
| forkedFrom | None |
| Methodology | TVL is the tokens held in every A Few Pools liquidity pool on Koinos, read from the pool contract (`get_pool`). Only KOIN, vUSDT, vUSDC and vETH are counted. |
| Github org/user | bawcejawn |
| Referral program | No |

Tick "Allow edits by maintainers" when opening it.

## Limits to tell DefiLlama if they ask

- The list of pairs is fixed in the file. When a new pool is opened, its pair must be added there too.
- VHP, UP and other tokens without a CoinGecko id are not counted (DefiLlama prices only known tokens).
- vUSDT/vUSDC/vETH are Vortex bridge tokens, priced as USDT/USDC/ETH.
