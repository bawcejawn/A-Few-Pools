# koinos.io/ecosystem card (pull request to koinos/koinos-io-website)

Repository: https://github.com/koinos/koinos-io-website (branch `master`). Cards live in `pages/ecosystem.js`, in the
`ecosystemProjects` list; DEX cards come first (KoinDX, KoinFlow, Trade Koinos). Icons go in
`public/images/pages/ecosystem/`.

## 1. Icon

Upload our `img/logo-mark.svg` renamed to **`afewpools.svg`** into `public/images/pages/ecosystem/`.

## 2. Card (paste right after the Trade Koinos card, before Kollection)

```js
  {
    name: "A Few Pools",
    description: "A Few Pools is a live, non-custodial Koinos mainnet DEX and swap aggregator: its own liquidity pools plus best-price routing across KoinDX, with Rebalance, Baskets and a swap box other sites can embed.",
    icon: "/images/pages/ecosystem/afewpools.svg",
    links: [
      { label: "Website", url: "https://afewpools.com/" },
      { label: "GitHub", url: "https://github.com/bawcejawn/A-Few-Pools" },
    ],
  },
```

No `sourceCodeStatus` line: our full source is public for review (source-available licence), which is what the page
checks for.

## 3. Pull request text

Title: `Ecosystem: add A Few Pools (DEX and swap aggregator)`

> Adds A Few Pools (https://afewpools.com) to the ecosystem page, next to the other exchanges.
>
> - Live on Koinos mainnet since November 2026. Pool contract `17JXKTCKbhAemkUnU7414frEXBj2X6DebR`.
> - Non-custodial: users sign every swap in their own wallet (Kondor, KOIN Vault, WalletConnect).
> - Source code is public: https://github.com/bawcejawn/A-Few-Pools
> - Icon: our own logo (SVG), added as `public/images/pages/ecosystem/afewpools.svg`.
>
> Facts, logos and live data for listings: https://afewpools.com/press.html
