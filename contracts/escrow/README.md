# A Few Pools escrow (Koinos smart contract, template `afp-escrow/1`)

Two people swap tokens without trusting each other. The deal logic is the audited Koinos Tools escrow v2; this
version adds an owner, a 24-hour upgrade notice, a pause and an in-contract fee (design: Carl, 2026-12-15).

| method | who | what |
|---|---|---|
| `initialize(owner, settings)` | contract key, once, in the upload transaction (all three authorize flags on, storage empty: AB-170) | owner and first fee settings |
| `create(...)` | maker | deposit `give_amount` (at least 2 units; it must arrive exactly and be able to leave again: up to 10,000 units go back and in, so a percentage tax shows); at most 20 open deals per maker; refused while paused or while an upgrade is announced |
| `take(..., fee_give, fee_get)` | taker | maker gets exactly `get_amount`; taker pays `fee_get` on top and gets `give_amount - fee_give`; refused unless the terms and fees match |
| `cancel(id)` | maker; anyone after the deadline or while an upgrade is announced | tokens back to the maker; always works |
| `cancel_to(id, to)` | maker | tokens to another wallet of the maker's; always works |
| `propose_owner`, `accept_owner` | owner, then the new owner | two-step handover; clears guardian, announced upgrade and announced fee change |
| `set_guardian` | owner | a wallet that may pause but never resume |
| `set_paused`, `set_token_paused` | owner or guardian (pause), owner (resume) | stops create and take only |
| `announce_settings`, `cancel_settings` | owner | fee wallet, fee (0 to 15 bps per side), up to 10 per-token caps; effective 24 hours after the announcement |
| `announce_upgrade(code_sha256, flags)`, `cancel_upgrade` | owner | the contract key may upload exactly that code (sha256 and all three authorize flags) only 24 hours to 8 days later, owner paying and signing, once, and only when no deal is open (`get_open_total` = 0; anyone may return an open deal to its maker during an announcement, and a deal whose token no longer pays out can be parked, below); after an announcement ends the next must wait 7 days, or twice as long as it was open if that is more (so announcements can block new deals at most a third of the time). The event at the upload has `applied` = true and names the code |
| `park(deals)` | guardian (named at least 7 days before the announcement), only 24 hours to 4 days after it | set aside up to 50 open deals whose give token is paused here, so they stop holding up that one upload, which then waits 3 days more (see "Parking") |
| `get_*` | anyone | read-only (`get_upgrade` shows an announced upgrade, `get_open_count` a maker's open deals) |

## Parking: a frozen token can't block upgrades (AB-260)

An upload waits until every deal is closed, and a deal closes only if its give token lets the escrow send it back. A
token that pauses, freezes or blocks the escrow (anyone can make such a token) would therefore block every upgrade for
good. So during an announced upgrade, once the 24-hour notice is over, the guardian may **park** such a deal:

1. `set_token_paused(token, true)`: only deals whose **give** token is paused in the escrow can be parked.
2. `park(deals)`: up to 50 deal numbers in one call; run it again for more. Deals closed or parked meanwhile are skipped.

A parked deal keeps its tokens, its record and its maker's rights: `cancel` and `cancel_to` work as before, as soon as the
token lets them. It only leaves `get_open_total` (and shows in `get_parked_total`) for this one announcement. When the
announcement ends (used, cancelled or run out), or the owner resumes the token, parking lapses and the deal counts as open again.

**The upload then waits 3 days more, counted from the last park.** So pausing, parking and uploading can never come in one
go: for three days everybody sees which deals are parked, and the maker (or anyone, for them) can still return a deal
whose token works after all. The wait ends early only when no parked deal is left.

What this means, plainly: the contract can't check whether a token really refuses (on Koinos a refusal reverts the whole
transaction), so parking is a judgement. That is why it takes a third wallet (AB-320), named at least 7 days before the
announcement. The owner names the guardian, so somebody who holds the owner's and the contract's key can still name a wallet of
their own: that takes at least 11 days (7 + 1 + 3), all of it in public events, and anyone can return every deal whose token
works in the last four. **A guardian change nobody expected is the first warning sign.** Keep the guardian's
wallet on another device than the owner's, and name it when the escrow is set up. A maker who does nothing for those four days may end up
under new code without having cancelled. What protects them: the 24-hour notice, the third key, the 3 days after a park, the public
events (upgrade, pause, parked) and the exact code fingerprint named in the announcement.

**Rule for every new version of this contract: it must keep honouring every open deal, parked ones included.** Storage
spaces 0 to 3, 12 and 13 keep their meaning, and `cancel` and `cancel_to` must keep paying the maker back.

Fees round up to whole token units (0.15% of 666 units is 1), so splitting a deal into dust never dodges the fee.
On tiny amounts that minimum of 1 unit is more than 0.15% (2 units given pays 1): the taker sees both fees and names
them in `take`, so nothing is charged by surprise. For real amounts (8-decimal tokens) the difference is at most
0.00000001 of a token.

Pause: the guardian's authority is checked before the owner's, so an owner wallet whose own check fails can't block
the guardian's pause (a guardian wallet that fails its check is fixed by the owner naming another guardian).

An upgrade never goes in over open deals, except parked ones. Both counts (per maker, space 12, and all makers, space 13)
include parked deals, so new code must keep using them as they are.

Every call except the reads must come straight from the signer's transaction, never from another contract.

## Putting it on the chain (once; AB-263, AB-264)

Not deployed anywhere yet. Don't start until the outside audit passed and the Koinos core developers say the chain is
safe. `deploy.js` does it in ONE transaction (upload with all three `authorizes_*` flags on, plus `initialize`), so nobody
can get in between. Its settings are fixed in the file and reviewed: 0.15% a side to the site's fee wallet, at most
30 vUSDT / 30 vUSDC a side. Run in this folder, on the PC (`npm ci --ignore-scripts` first):

1. `node deploy.js keygen` makes a **new** key and prints the escrow's address. Never use a key that ever signed anything,
   and never send anything to that address: a token remembers an allowance given before the upload, the contract can't
   see it, and it could move people's deposits later.
2. `node deploy.js deploy <ownerWallet> https://api.koinos.io` refuses a used key (history and transaction count on two
   nodes, allowances on KOIN, vUSDT, vUSDC, vETH), prints every setting to compare, and saves `escrow-deploy-tx.json`.
   Nothing is sent. The owner wallet pays and signs, which proves someone holds its key. It can't be the fee wallet.
3. On the Owner page press "Send prepared escrow setup", choose that file, compare the fingerprint, sign in Kondor. The
   page saves `escrow-deploy-tx-signed.json`. (If Kondor left the transaction exactly as prepared, the page can send it
   itself and says so: then skip step 4 and confirm `escrow-deploy-tx.json`.)
4. `node deploy.js send <that file> https://api.koinos.io` checks everything again (the key too) and sends it.
5. `node deploy.js confirm <that file> https://api.koinos.io` reads everything back: code, flags, owner, no guardian, fees,
   caps, no allowance, and that nothing but this upload ever touched the address (somebody else's deal or transfer right
   after it shows here too; Claude reads each one). All lines must say `ok`.
6. One pull request then names the address and owner in `js/pools-config.js` (`escrowUpgradeable`) AND the address in
   `js/code-pin.js` (`ADDRESSES.escrowUpgradeable`; a test compares them). Until then no page uses it, and the page refuses to
   send to it, also on a test chain.
7. Move the key to the USB stick. A later upgrade needs it, together with the owner's 24-hour announcement.

The pages use only the reviewed build: its fingerprint is in `js/code-pin.js`, `js/escrow-page.js`, `js/pools.js` and Koinos
Tools (AB-262). After an upgrade they refuse the escrow until a pull request
adds the new fingerprint. So for every upgrade, in this order:

1. Merge the new fingerprint next to the old one here **and in Koinos Tools** before the upload. Otherwise a maker, also of
   a parked deal, can't cancel from the pages in between.
2. Announce. After 24 hours the guardian parks what is stuck; the last moment for it is 4 days after the announcement.
3. Upload 3 days after the last park, before the 8 days are over. A later pull request drops the old fingerprint.

Tests: `npm ci --ignore-scripts && node scripts/fix-stdin.cjs && npm test` (as-pect).
