// Review (A-Few-Pools 77b1bd6), area BOT. Finding RB-01 (AB-005 / AB-047 compensating control).
// The pool upgrade watch compares the code hash every few minutes and reads the POOL ADDRESS's account history.
// But Pool.ts emits pool.upgrade_event with impacted = [] (Pool.ts:614, 626, 667) and authorize() makes the OWNER
// wallet pay every upload (Pool.ts:662-663). Koinos account history indexes a transaction under its payer and the
// addresses its events name as impacted, so the announce+upload transaction lands in the OWNER's history, not the
// pool's. Between two checks an attacker holding both keys can do:
//   T1 (payer owner): announce_upgrade + upload B          (pool history: nothing)
//   T2 (payer attacker): B moves the pools' tokens out     (pool history: yes, via token transfer events; no upload op)
//   T3 (payer owner): announce_upgrade + upload A again    (pool history: nothing)
// At the next check the hash is A again, get_upgrade is closed (0): no email at all.
// SAFE behaviour asserted: an upload of the pool's code between two checks always emails, even when the final hash
// equals the old one. (A fix may read the owner's history; the mock answers any address the way a node indexes.)
// Fixed by AB-067: the watch also reads the owner's history (bot/src/bot.js upgradeWatch).
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Bot } = require('../src/bot');

const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';
const OWNER = '1OwnerWa11etxxxxxxxxxxxxxxxxxxxxx';
const ATTACKER = '1Attackerxxxxxxxxxxxxxxxxxxxxxxxx';
const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK';
const A = 'aa'.repeat(32);
const FLAGS = 'call_contract=true transaction_application=false upload_contract=true';

// a node-like history: a transaction is listed under its payer and under every address an event names as impacted
function makeChain() {
  const txs = [];
  const indexed = addr => txs.filter(t => t.payer === addr || t.events.some(e => (e.impacted || []).includes(addr)));
  const toVal = (t, i) => ({ seq_num: String(i), trx: { transaction: { id: t.id, operations: t.ops, header: { payer: t.payer } }, receipt: { events: t.events } } });
  const chain = {
    txs,
    state: { announcedAt: '0', allowedFrom: '0', allowedUntil: '0', hash: A, flags: FLAGS },
    async upgradeState() { return { ...this.state }; },
    async getOwner() { return OWNER; }, async poolOwner() { return OWNER; },
    async accountHistory(addr, seq = 0) { return indexed(addr).map(toVal).filter(v => +v.seq_num >= +(seq || 0)); },
    // same contract as chain.upgradeEvents (bot/src/chain.js:315-343): history of `addr`; uploads of `opts.contract || addr`
    async upgradeEvents(addr, seq, urls, opts = {}) {
      const target = opts.contract || addr;
      const list = indexed(addr);
      if (seq == null) return { events: [], next: list.length };
      const events = [];
      list.forEach((t, i) => {
        if (i < seq) return;
        for (const o of t.ops) if (o.upload_contract && o.upload_contract.contract_id === target) events.push({ name: 'upload_contract', tx: t.id, seq: i, args: {} });
        for (const e of t.events) if (e.source === target && /upgrade_event$/.test(e.name)) events.push({ name: e.name, tx: t.id, seq: i, args: e.args || {} });
      });
      return { events, next: list.length };
    },
  };
  return chain;
}

function makeBot(chain) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-reupload-'));
  const mails = [];
  const notifier = { state: {}, async send(kind, key, title, body) { mails.push({ key, title, body }); return true; }, dailyDue() { return null; } };
  const bot = new Bot({ mode: 'paper', rpc: [], producerAddress: '1DAHmrQJMAbn4FmMMrew78wPUizjVdbBrd', reserveKoin: 100, lowBalanceKoin: 150, pollMs: 3000, remotePause: false,
    vhp: { enabled: false }, loops: { enabled: false }, paper: { startKoin: 1000 }, ownPools: { contract: POOL, pairs: [] } }, { chain, dataDir: dir, notifier });
  return { bot, mails };
}

test('review RB-01: announce+upload B, drain, announce+upload A again between two checks still emails', async () => {
  const chain = makeChain();
  const { bot, mails } = makeBot(chain);
  const t = bot.upgradeTargets()[0];
  await bot.upgradeWatch(t); // "Pool upgrade watch is ON"
  const upEv = { source: POOL, name: 'pool.upgrade_event', impacted: [], args: { cancelled: true } };
  chain.txs.push({ id: '0xT1', payer: OWNER, ops: [{ call_contract: { contract_id: POOL } }, { upload_contract: { contract_id: POOL } }], events: [upEv] });
  chain.txs.push({ id: '0xT2', payer: ATTACKER, ops: [{ call_contract: { contract_id: POOL } }],
    events: [{ source: KOIN, name: 'token.transfer_event', impacted: [ATTACKER, POOL] }] });
  chain.txs.push({ id: '0xT3', payer: OWNER, ops: [{ call_contract: { contract_id: POOL } }, { upload_contract: { contract_id: POOL } }], events: [upEv] });
  // final state is exactly as before: same hash, no open announcement
  await bot.upgradeTick();
  const alerts = mails.slice(1).filter(m => /UPLOADED|CODE CHANGED|ANNOUNCED/i.test(m.title));
  assert.ok(alerts.length >= 1, `RB-01: two uploads of the pool's code between checks sent no alert; mails: ${JSON.stringify(mails.map(m => m.title))}`);
});
