# Liquidity plan: how deep the pools should be, and 30/60/90-day targets

Written 2026-12-02. Plain-English plan, no code changes. Numbers come from the repo's own data jobs
(`stats` branch: `pools.jsonl` snapshot of 2026-12-02 11:19 UTC, `koindx.jsonl` 2026-11-28 to 2026-12-02)
and the bot's last published status. KOIN is valued at about **$0.0153** (your KOIN/vUSDT pool price that day).
Re-check the numbers at each milestone; the Koinos market is small, so a few big trades can change them.

## 1. Where things stand today

**Your pools** (both sides added together):

| Pool | Fee | What's in it | Value |
|---|---|---|---|
| KOIN/vETH | 3% | 11,458 KOIN + 0.0885 vETH | ~$350 |
| KOIN/vUSDT | 3% | 10,180 KOIN + 155 vUSDT | ~$310 |
| KOIN/vUSDC | 3% | 11,781 KOIN + 183 vUSDC | ~$360 |
| vETH/vUSDT | 1% | 0.040 vETH + 76 vUSDT | ~$150 |
| vETH/vUSDC | 1% | 0.043 vETH + 81 vUSDC | ~$160 |
| vUSDT/vUSDC | 3% | 52 vUSDT + 54 vUSDC | ~$105 |
| **Total** | | about 33,000 KOIN plus the other tokens | **~$1,450** |

**The whole Koinos DEX market is small.** The biggest KoinDX pair (KOIN/vUSDT) holds about $10,200 and trades
about $300 a day. KOIN/VHP holds about $9,000 (about 300k KOIN deep) and trades about $420 a day. KoinDX's
KOIN/vUSDC pair holds only about $470 and KOIN/vETH about $1,300. Most other pairs trade close to nothing.

**What the pools earn now.** The owner's 10% share of fees grew by about 13.7 KOIN plus a little vETH between
2026-11-30 and 2026-12-02. That points to roughly **100 KOIN a day in total fees** (about $1.50) across your pools,
about 40% a year on the money in them. Most of it comes from KOIN/vETH and KOIN/vUSDC. KOIN/vUSDT did not trade at
all on 2026-12-01 to 12-02. If the bot claimed fees in between, the real number is a bit higher.

**The bot's loops** made about 91 KOIN on 207 loops on 2026-11-30 (about 0.44 KOIN a loop), with a 500 KOIN bankroll.

## 2. What "enough liquidity" means here

More money in a pool helps in three ways, and each has a ceiling:

1. **Fees.** You earn on trades, not on size. A pool only earns more when it is deep enough to win trades from KoinDX.
   The swap page sends a trade to your pool when your pool gives a better price after fees. At 3% versus KoinDX's
   0.25%, your pool wins small trades only where KoinDX is thin: on KOIN/vUSDC (KoinDX has ~$235 a side) you already
   win almost every trade; on KOIN/vUSDT (KoinDX has ~$5,100 a side) you win only trades above about $70.
2. **Loops.** A loop's profit grows with the depth of the thinnest pool it passes through. Your pools are often the
   thin link, so deeper pools mean bigger loops for the same price gap. But gaps are made by outside trades, and
   Koinos only has about $1,000 to $1,500 of DEX trading a day, so loop profit has a low ceiling at today's size.
3. **Trust and visibility.** People add liquidity where liquidity already is. Being the deepest pool on a pair
   gets you listed, routed to and noticed.

**The sweet spot right now:** be the deepest pool on the thin pairs (vUSDC, vETH) and reach a good share of the
big one (vUSDT). Going far past KoinDX's depth adds little income until Koinos trading grows, and it ties up KOIN.

**VHP note.** Pool depth does not change the VHP edge. The bot buys VHP below burn on KoinDX's KOIN/VHP pool, and
that edge depends on people selling VHP there. Your pools help VHP only through bigger loop profits that the bot
can then spend on VHP. Carl's rule (2026-12-04): no real amount of VHP goes into pools, because VHP in a pool is VHP that
is not mining. A small KOIN/VHP seed pool (about 100 KOIN + 100 VHP) is fine, so others can add to it (lever 4).

**Trade-off to keep in mind.** Every pool is half KOIN and half something else. To fill the other half you
sell KOIN for vUSDT, vUSDC or vETH, and if KOIN rises the pool slowly sells KOIN as well. That is the opposite of
holding KOIN for VHP. So liquidity should be a set slice of your mining, not all of it.

## 3. Targets

**Budget:** put about **25% of your mining** (about 2,100 KOIN a day, roughly $975 a month) into pools for the
first 30 days. At each milestone, look at fees and loop profit on the pools and bot pages and decide whether to raise
or lower the slice. Bot loop profit and claimed fees come on top.

**Each pool has its own target.** The table below is per pool, sorted by priority (fill the top one first).
The bold totals at the bottom are all six pools added together, not a target for each pool.
Values are both sides of a pool added together, in dollars at today's KOIN price.

| Priority | Pool | Now | KoinDX same pair | Day 30 | Day 60 | Day 90 | Why this order |
|---|---|---|---|---|---|---|---|
| 1 | KOIN/vUSDT | $310 | ~$10,200 | $800 | $1,300 | $2,000 | Busiest pair on Koinos; vUSDT is easy to buy |
| 2 | KOIN/vETH | $350 | ~$1,300 | $650 | $1,000 | $1,500 | Earns the most fees today; pass KoinDX by day 90 |
| 3 | KOIN/vUSDC | $360 | ~$470 | $600 | $900 | $1,300 | You become the deepest vUSDC pool; vUSDC is scarce |
| 4 | vUSDT/vUSDC | $105 | small | $150 | $300 | $400 | Cheap to grow, helps loops between the two stables |
| 5 | vETH/vUSDT | $150 | small | $150 (hold) | $250 | $400 | Little trading; grow only after the KOIN pools |
| 6 | vETH/vUSDC | $160 | small | $150 (hold) | $250 | $400 | Same as above |
| | **All pools together** | **~$1,450** | | **$2,500** | **$4,000** | **$6,000** | |

Roughly, to reach the day-30 targets you add about $490 to KOIN/vUSDT (about 16,000 KOIN plus 245 vUSDT),
$300 to KOIN/vETH (about 9,800 KOIN plus 0.075 vETH), $240 to KOIN/vUSDC (about 7,800 KOIN plus 120 vUSDC)
and $45 to vUSDT/vUSDC. Half of each amount is KOIN and half is the other token.

- **Day 30 ($2,500):** your mining alone gets you here. You become the deepest vUSDC pool on Koinos. Only KOIN
  pairs grow, because loops start in KOIN and that is where the trading is.
- **Day 60 ($4,000):** about $500 of it should come from other people. That needs the pool v2 upgrade live
  (see lever 1) and the community messages (lever 6).
- **Day 90 ($6,000):** about $1,500 from other people. You pass KoinDX on KOIN/vETH and reach about 20% of
  KoinDX on KOIN/vUSDT. Your pools together would then be about the size of Koinos' biggest single pair.

**How to fill the other half without wasting money:**
- **vUSDT:** buy it in small pieces on the swap page, about 20 to 50 vUSDT at a time (under 1% of KoinDX's
  vUSDT side), then wait a few hours so the price comes back. The Day 30 target needs about 250 vUSDT, about 8 a day.
- **vUSDC and vETH:** Koinos has too little of these to buy much without pushing the price up. Use what the bot's
  vUSDC/vETH loops earn, and grow these pools slowly. Bringing USDC or ETH over from Ethereum through the Vortex
  bridge is the real way to add a lot, but it costs network and bridge fees. That is your money decision, and Claude
  cannot do it for you.
- Always add both sides at the pool's current price (the pools page does this), so you never sell KOIN cheaply.

## 4. Growth levers beyond a KoinosScan listing and sharing the site

Ranked by value for the effort. "You" means steps only you can take; Claude can prepare pull requests for the rest.

| # | Lever | Value | Effort | Who |
|---|---|---|---|---|
| 1 | **Finish the pool v2 upgrade** (PR #19). Today the contract key can still replace the pool code, so an outsider adding money must trust you. After v2 the key is locked out and upgrades must be announced. This is the main thing that makes other people willing to deposit. | High | Medium | You run the Harbinger test, then mainnet; Claude checks each step |
| 2 | **A set weekly deposit.** Turn the 25% slice into one routine, for example every Sunday add your week's slice to the pool furthest below its target. Small and steady keeps prices calm and the targets on track. | High | Low | You |
| 3 | **Test lower fees with the v2 fee controls** (after v2 is live). At 3%, KOIN/vUSDT wins only trades above about $70. Try 1% there for two weeks and compare fees a day. Keep 3% where you are already the deepest (vUSDC). Fee changes are instant within the 3% cap. | Medium-high | Low | You change it in the owner panel; Claude reads the results |
| 4 | **A small KOIN/VHP seed pool** (after the v3 upgrade, when new pools can be created). Seed it with about 100 KOIN + 100 VHP so other people can add to it; never put more of your own VHP in, because VHP in a pool is not mining. It is the busiest pair on Koinos, so outside deposits could make it earn. | Medium | Low | You create and seed it; Claude checks the steps |
| 5 | **Let the bot reinvest part of its loop profit.** The bot already reinvests your 10% fee share. A setting (off by default) could also put a set share of loop profit into the pools. It is a bot change, so it needs a test, a review and your OK. | Medium | Medium | Claude builds after your OK |
| 6 | **Ask Koinos projects and wallets to list or route through your pools**: Kondor wallet, KoinDX's token list, Koinos community channels and the Vortex bridge team (as a place to trade bridged vUSDC/vETH). Free, just messages. | Medium | Low | You send; Claude can draft them |
| 7 | **A simple liquidity "how-to" page** with numbered steps and the risks in plain words. It lowers the fear for first-time liquidity providers. | Medium | Low | Claude (site PR) |
| 8 | **Rewards for early depositors** (for example sharing part of your 10% owner cut with them). This works, but it pays out real money and needs careful contract or bot work. Leave it until the v2 upgrade is live and the earlier levers are tried. | Medium | High | Later, your decision |

Everything above stays within the project rules: Claude makes no transactions and buys nothing. Deposits, fee changes,
bridging and messages to other teams are steps you take yourself.

## 5. Check-ins

- **Day 30 (around 2027-01-01):** total pool value against $2,500, fees a day, loop profit a day. Decide on the mining slice.
- **Day 60 (around 2027-01-31):** has anyone else deposited? If not, look at levers 6 and 7 again before adding more yourself.
- **Day 90 (around 2027-03-02):** if fees per dollar fell as the pools grew, stop growing and hold. Depth past what
  the market trades is money sitting still.
