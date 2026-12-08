// Settings for the pools page. After the pool contract is deployed, put its address in `contract`
// (and the owner's address in `owner`). Everything else updates itself from the chain.
// These values can't be changed by a link: the site ignores any contract or node given in the address bar.
window.POOLS_CONFIG = {
  network: 'mainnet',
  rpc: 'https://api.koinos.io',
  contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', // pool contract (deployed 2026-11-29)
  // 0.1% aggregator fee (swaps that don't use A Few Pools) is paid in KOIN to this wallet: the operator's bot
  feeTo: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ',
  // Baskets contract (contracts/baskets): saved and sponsored Baskets. Uploaded and confirmed 2026-12-04 (code 5121b684...f8cc73)
  baskets: '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch',
  // Roadmap votes contract (contracts/votes). Set up and confirmed 2026-12-06 (code 129ef5a9...9c2f, all three flags on)
  votes: '13MaPxYJYkmbjthL9X9JCmXfjS5Gi1yr24',
  // Liquidity lock contract (contracts/sharelock): holds launchers' pool shares until a date or for good. No owner, code can
  // never change. Uploaded and confirmed 2026-12-06 (code d4946568...ceec, all three flags on, pool 17JXKTCK...)
  shareLock: '14iGTHgHY9eoHBbwzABs64yuBw1aAAJD4U',
  // Escrow swap (escrow.html) and Cross-chain swap (cross-chain.html), code from Koinos Tools (MIT, kt/LICENSE).
  // Each address is filled in a reviewed pull request after Carl uploads that contract (docs/p2p-swaps.md). Empty = not live.
  escrow: '1JdWbd5SrK4rkmqNABubLr4q8JPbpq5vhJ', // Koinos Tools escrow (no owner, no fee, code can never change). Uploaded by Carl 2026-12-06 from the "AFP Escrow" Kondor account; checked on chain: code 00792685...8ad3 (koinos-tools-escrow/1), all three flags on
  offers: '', // the offer board (contracts/offers): listings cost 1 vUSDT, paid to feeTo
  // feeTo: each EVM chain's own fee wallet (Carl, 2026-12-08); the swap contract on that chain pays fees straight to it
  // Base: put there by Carl 2026-12-08 (creation tx 0xf6aacdc6…f059); runtime code = afp-escrow-fee/1, fee wallet 0x4E89…1BfF
  escrowEvm: { 'evm-8453': '0xeE974e00E1bc9cF38bB6315c801076a9183e08a7' }, // the A Few Pools escrow (afp-escrow-fee/1) on each EVM chain, once Carl puts it there, e.g. { 'evm-8453': '0x...' }; its fee wallet is crossChain.feeTo[chain]. Empty = that chain is not live on escrow.html
  // EVM fee wallet: Carl's MetaMask account (one address on every EVM chain), given in chat 2026-12-08 13:28 UTC. Fees from the
  // cross-chain swap contract and the EVM escrow go straight here. Setting it turns nothing on: a chain goes live only once its
  // contract is listed (crossChain.deployments / escrowEvm) and its code and fee wallet check out on chain.
  crossChain: { mainnet: false, deployments: {}, feeTo: { 'evm-1': '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF', 'evm-8453': '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF', 'evm-42161': '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF', 'evm-10': '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF', 'evm-137': '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF', 'evm-43114': '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF', 'evm-56': '0x4E898B4dBBB48360a1A9fFa3Eb9d9f167F891BfF' } }, // e.g. { mainnet: true, deployments: { 'koinos-mainnet': '1...', 'evm-8453': '0x...' }, feeTo: { 'evm-8453': '0x...' } }
  owner: '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', // owner/admin wallet; shown as the pool operator; the contract itself decides who the owner is
  explorer: 'https://koinosscan.com/tx/',
  // WalletConnect (Reown) project for phone wallets. Not a secret: it ships in every page that uses WalletConnect.
  // Ethereum swaps: the 0.1% aggregator fee is sent as ETH to this address (receive-only; set it to open Ethereum swaps)
  ethPublic: true, // show the Ethereum swap tab to everyone (only once MetaMask no longer warns about this domain)
  ethFeeTo: '0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb',
  walletConnectProjectId: '3450f4e88807ee3ac810201924215583',
  tokens: [
    { sym: 'KOIN', id: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', dec: 8 },
    { sym: 'vETH', id: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', dec: 8 },
    { sym: 'vUSDT', id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', dec: 8, usd: 1 },
    { sym: 'vUSDC', id: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', dec: 8 }, // valued at its Koinos price, not a fixed $1
  ],
  // the pools the page looks for (fee comes from the chain)
  pairs: [
    ['KOIN', 'vETH'], ['KOIN', 'vUSDT'], ['KOIN', 'vUSDC'],
    ['vETH', 'vUSDT'], ['vETH', 'vUSDC'], ['vUSDT', 'vUSDC'],
  ],
  koinUsdPool: '1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN', // KoinDX KOIN/vUSDT, for USD values
};
