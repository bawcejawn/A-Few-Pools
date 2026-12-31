// The official token and contract addresses A Few Pools uses: one list for the Tokens page, the ✓ marks in the
// token pickers, and the Ethereum swap tab. Sources: Vortex bridge app config (vortexbridge.io), KoinDX token list,
// Uniswap deployment docs, Circle/Tether. Each token's symbol and decimals are re-checked on the chain by the Tokens page.
window.OFFICIAL_TOKENS = {
  koinos: [
    { sym: 'KOIN', name: 'Koinos (native token)', id: '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', dec: 8, note: 'The KOIN token itself.' },
    { sym: 'VHP', name: 'Virtual Hash Power', id: '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq', dec: 8, note: 'Made by burning KOIN; used to produce blocks.' },
    { sym: 'vETH', name: 'ETH bridged by Vortex', id: '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', dec: 8, twin: 'ETH', note: 'Made by the Vortex bridge. The bridge is paused after a hack, so it cannot be changed back to ETH right now.' },
    { sym: 'vUSDT', name: 'USDT bridged by Vortex', id: '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', dec: 8, twin: 'USDT', note: 'Made by the Vortex bridge. The bridge is paused after a hack, so it cannot be changed back to USDT right now.' },
    { sym: 'vUSDC', name: 'USDC bridged by Vortex', id: '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj', dec: 8, twin: 'USDC', note: 'Made by the Vortex bridge. The bridge is paused after a hack, so it cannot be changed back to USDC right now.' },
    { sym: 'UP', name: 'UP', id: '17t977jJZ7DYKPQsjqtStbpvmde1DditXW', dec: 8 },
    // RLE: added 2026-12-05 at Carl's request (he is opening a pool with it). Same KoinCity token code as UP (hash
    // checked on chain 2026-12-04); get_info on chain says RL-ENERGY / RLE / 8 decimals. Not on KoinDX's list.
    { sym: 'RLE', name: 'RL-ENERGY', id: '1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ', dec: 8, note: 'A Koinos community token (KoinCity).' },
    // KOINDX: added 2026-12-05 at Carl's request. Read on chain that day: symbol KOINDX, 8 decimals, supply 350,000,000;
    // its own code (not the KoinCity template), with mint and burn. On KoinDX's token list.
    { sym: 'KOINDX', name: 'Koindx Token', id: '1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg', dec: 8, note: 'The token of the KoinDX exchange.' },
    // BUN and FLOUR: added 2026-12-08 at Carl's request, so the Koinos Tools picture book's swap links work
    // (docs/book-links.md). Read on chain that day: Koinos Tools reward tokens, 8 decimals, coins made only by free
    // claims (once per wallet per gift). FLOUR takes a 2% tax on trades with our pool: a buy arrives 2% short, a sell or
    // deposit costs 2% on top (the pool still receives exactly what it priced). Their only pool is BUN/FLOUR.
    { sym: 'BUN', name: 'Bun Coin', id: '1AzD8atS6Y7kg9BNpfvzMiZ2gpRigi6Anc', dec: 8, note: 'Picture-book coin (Koinos Tools): free to claim, for learning.' },
    { sym: 'FLOUR', name: 'Flour', id: '13bm6b223bAnXrUfWHSpx6u3RR2eUs1zrb', dec: 8, taxBps: 200, note: 'Picture-book coin (Koinos Tools): free to claim. 2% tax on buys and sells with A Few Pools.' },
  ],
  ethereum: [
    { sym: 'vKOIN', name: 'KOIN bridged by Vortex', id: '0xa50ad3a559A10f384a5bB2e27516f63E0B937b1A', dec: 8, twin: 'KOIN', note: 'KOIN on Ethereum, made by the Vortex bridge. The bridge is paused after a hack: do not buy vKOIN, it cannot be changed back to KOIN right now.' },
    { sym: 'ETH', name: 'Ether (native; WETH when wrapped)', id: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', dec: 18, native: true, note: 'Address shown is WETH, the wrapped form Uniswap pools use.' },
    { sym: 'USDT', name: 'Tether USD', id: '0xdAC17F958D2ee523a2206206994597C13D831ec7', dec: 6 },
    { sym: 'USDC', name: 'USD Coin', id: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', dec: 6 },
  ],
  contracts: [
    { net: 'koinos', name: 'A Few Pools pool contract', id: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR' },
    { net: 'koinos', name: 'KoinDX router', id: '17e1q6Fh5RgnuA8K7v4KvXXH4k9qHgsT5s' },
    { net: 'koinos', name: 'Vortex bridge, paused: do not use (Koinos side)', id: '1aqHtNRDkiAZeFtuM8fRFuurcje6eHqF8' },
    { net: 'ethereum', name: 'Vortex bridge, paused: do not use (Ethereum side)', id: '0x2F2f36A88DD5ff8d53Ba2505b2DbC0C153d910Ab' },
    { net: 'ethereum', name: 'Uniswap Universal Router (used by the Ethereum tab)', id: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af' },
    { net: 'ethereum', name: 'Uniswap Permit2 (approvals)', id: '0x000000000022D473030F116dDEE9F6B43aC78BA3' },
    { net: 'ethereum', name: 'A Few Pools fee address (receives every A Few Pools fee on Ethereum and the other EVM chains)', id: '0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb' },
  ],
  // look-alikes people mix up with official tokens (the Koinos ones were read on chain 2026-12-05: each has its own
  // code, with mint and burn, and none is the Vortex token; Carl asked to list them the same day)
  notThese: [
    { net: 'ethereum', short: 'Old KOIN', name: 'The original ERC-20 KOIN (from before Koinos mainnet)', id: '0xed11c9BCF69fdD2EEFd9Fe751BfcA32f171D53Ae', note: 'from before Koinos launched; it is not vKOIN and the bridge does not use it.' },
    { net: 'solana', short: 'vKOIN', name: 'vKOIN on Solana (Wormhole copy of vKOIN)', id: '8AUxdPqYU4FBy5rZDhMJxTniPs7gtEfdHjP3UKM71m6G', note: 'a copy made by another bridge (Wormhole); A Few Pools does not support Solana.' },
    { net: 'koinos', short: 'ETH', name: 'A token called ETH on Koinos', id: '15twURbNdh6S7GVXhqVs6MoZAhCfDSdoyd', note: 'not vETH; the Vortex bridge does not use it (likely from an older bridge).' },
    { net: 'koinos', short: 'USDT', name: 'A token called USDT on Koinos', id: '19WrWze3XAoMa3Mwqys4rJMP6emZX2wfpH', note: 'not vUSDT; the Vortex bridge does not use it.' },
    { net: 'koinos', short: 'USDT', name: 'Another token called USDT on Koinos', id: '14MjxccMUZrtBPXnNkuAC5MLtPev2Zsk3N', note: 'not vUSDT; the Vortex bridge does not use it.' },
  ],
};
window.OFFICIAL_TOKENS.isOfficial = (net, id) => (window.OFFICIAL_TOKENS[net] || []).some(t => t.id.toLowerCase() === String(id || '').toLowerCase());
// "Buy" link for an official Koinos token: opens the swap on the home page with KOIN -> token (vUSDT -> KOIN for KOIN).
// Only official tokens get a link (the swap ignores anything else in the address bar). Returns '' for any other token.
window.OFFICIAL_TOKENS.buyLink = id => {
  const list = window.OFFICIAL_TOKENS.koinos, t = list.find(x => x.id.toLowerCase() === String(id || '').toLowerCase());
  if (!t) return '';
  const koin = list.find(x => x.sym === 'KOIN').id, usdt = list.find(x => x.sym === 'vUSDT').id;
  return `./?from=${encodeURIComponent(t.id === koin ? usdt : koin)}&to=${encodeURIComponent(t.id)}`;
};
