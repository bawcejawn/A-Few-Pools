// #34 "This week on Koinos": the whole chain (contracts deployed/upgraded, Koinos Fund, busiest contracts) plus a
// smaller KoinDX section from the daily snapshots; read-only page. Carl 2026-12-03: Koinos-wide, KoinDX okay, no pVHP.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const M = require('../../js/market-note.js');
const ROOT = path.join(__dirname, '..', '..');
const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const D = 864e5, T0 = Date.parse('2026-12-01T12:00:00Z');
const snap = (days, pairs) => ({ at: new Date(T0 + days * D).toISOString(), pairs });

test('picks the snapshot nearest 7 days back and subtracts', () => {
  const hist = [
    snap(0, [{ id: 'A', vol: 100, tx: 10, usd: 50 }, { id: 'B', vol: 5, tx: 1, usd: 9 }]),
    snap(1, [{ id: 'A', vol: 150, tx: 15, usd: 50 }, { id: 'B', vol: 5, tx: 1, usd: 9 }]),
    snap(8, [{ id: 'A', vol: 400, tx: 40, usd: 60 }, { id: 'B', vol: 25, tx: 3, usd: 9 }, { id: 'C', vol: 999, tx: 9, usd: 1 }]),
  ];
  const w = M.weekly(hist, { A: { s0: 'KOIN', s1: 'vUSDT', t0: 'koin', t1: 'x' } }, T0 + 8 * D);
  assert.strictEqual(w.from, hist[1].at, 'day 1 is nearest to 7 days before day 8');
  assert.strictEqual(w.rows[0].name, 'KOIN/vUSDT');
  assert.strictEqual(w.rows[0].vol, 250); assert.strictEqual(w.rows[0].tx, 25);
  assert.strictEqual(w.rows[1].vol, 20);
  assert.ok(!w.rows.some(r => r.id === 'C'), 'a pair missing from the older snapshot is skipped, not counted from zero');
  assert.strictEqual(w.vol, 270); assert.strictEqual(w.tx, 27);
  assert.strictEqual(w.stale, false);
});

test('not enough data, unsorted input, stale data, counters that went backwards', () => {
  assert.strictEqual(M.weekly([snap(0, [])], {}, T0), null);
  assert.strictEqual(M.weekly(null, {}, T0), null);
  const w = M.weekly([snap(5, [{ id: 'A', vol: 10, tx: 1 }]), snap(0, [{ id: 'A', vol: 20, tx: 3 }])], {}, T0 + 10 * D);
  assert.strictEqual(w.rows.length, 0, 'a counter reset never shows as negative volume');
  assert.strictEqual(w.stale, true);
});

test('KoinDX: pVHP pairs are left out', () => {
  const hist = [snap(0, [{ id: 'P', vol: 0, tx: 0 }, { id: 'A', vol: 0, tx: 0 }]), snap(7, [{ id: 'P', vol: 900, tx: 9 }, { id: 'A', vol: 10, tx: 1 }])];
  const w = M.weekly(hist, { P: { s0: 'KOIN', s1: 'pVHP' }, A: { s0: 'KOIN', s1: 'UP' } }, T0 + 7 * D);
  assert.deepStrictEqual(w.rows.map(r => r.name), ['KOIN/UP']);
  assert.strictEqual(w.vol, 10);
});

const ID = n => '1' + String(n).repeat(33).slice(0, 33).replace(/[0OIl]/g, '2');
const A1 = ID(3), A2 = ID(4), A3 = ID(5), PV = ID(6);
function weekData() {
  const at = d => new Date(T0 + d * D).toISOString();
  return {
    v: 1, cursor: 100, cursorAt: at(8),
    days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7, 8].map(d => [at(d).slice(0, 10), { blocks: 1, tx: 10, payers: ['w' + (d % 3)], calls: { [A1]: d, [A2]: 1, [PV]: 99, '<script>': 50 } }])),
    uploads: [
      { at: at(7), id: A1, tx: 't1', kind: 'new' }, { at: at(7.1), id: A1, tx: 't1b', kind: 'upgrade' }, { at: at(8), id: A2, tx: 't2', kind: 'upgrade' },
      { at: at(7.7), id: A2, tx: 't2r', kind: 'reverted' },
      { at: at(0), id: A3, tx: 't0', kind: 'new' }, // older than 7 days before the last block read
      { at: at(7.5), id: PV, tx: 't3', kind: 'new' },
    ],
    system: [{ at: at(7.2), op: 'set_system_call', target: A2 }, { at: at(7.3), op: 'set_system_contract', target: 'javascript:x', on: true }],
    fund: { projects: [
      { id: 1, title: 'Old idea', status: 'active', votes: 50, firstSeen: null },
      { id: 2, title: 'Fresh idea', status: 'upcoming', votes: 1, firstSeen: at(7.9) },
      { id: 3, title: 'Done', status: 'past', votes: 999, firstSeen: null },
      { id: 4, title: 'pVHP rewards', status: 'active', votes: 9999, firstSeen: null },
    ] },
    labels: { [A1]: { l: 'Fogata pool', kind: 'known' }, [A2]: { l: 'kpred', kind: 'app' }, [PV]: { l: 'pVHP', kind: 'token' } },
  };
}

test('Koinos week: last 7 days of blocks, contracts deployed/upgraded, fund, busiest, no pVHP', () => {
  const w = M.koinosWeek(weekData(), T0 + 8 * D);
  assert.strictEqual(w.tx, 70, 'the last 7 day buckets');
  assert.strictEqual(w.wallets, 3);
  assert.strictEqual(w.from, new Date(T0 + 2 * D).toISOString().slice(0, 10), 'uploads use the same window as the counts');
  assert.deepStrictEqual(w.uploads.map(u => [u.id, u.label, u.isNew, u.upgrades]), [[A2, '"kpred" app', false, 1], [A1, 'Fogata pool', true, 1]], 'one row per contract; reverted never counted');
  assert.strictEqual(w.created, 1); assert.strictEqual(w.upgraded, 2, 'contracts upgraded (A1 after its first upload, A2)');
  assert.deepStrictEqual(w.busiest.map(r => r.id), [A1, A2], 'pVHP and a junk id are left out');
  assert.strictEqual(w.system.length, 2);
  assert.strictEqual(w.system[1].target, '', 'a bad address never becomes a link');
  assert.deepStrictEqual(w.fund.map(p => [p.title, p.isNew]), [['Old idea', false], ['Fresh idea', true]], 'open proposals, most votes first (the order the fund pays), no past, no pVHP');
  assert.strictEqual(w.stale, false);
  assert.strictEqual(M.koinosWeek(weekData(), T0 + 12 * D).stale, true);
  assert.strictEqual(M.koinosWeek(null, T0), null);
  assert.strictEqual(M.koinosWeek({ days: {} }, T0), null);
  const noFund = weekData(); delete noFund.fund;
  assert.strictEqual(M.koinosWeek(noFund, T0 + 8 * D).fund, null);
});

test('Koinos week: names a contract picked itself are quoted with their source, never passed off as ours', () => {
  const d = { labels: { [A1]: { l: 'KOIN', kind: 'token' }, [A2]: { l: 'koin', kind: 'name' }, [A3]: { l: 'fogata', kind: 'app' }, [PV]: { l: 'KOIN', kind: 'known' } } };
  assert.strictEqual(M.labelOf(d, A1), '"KOIN" token');
  assert.strictEqual(M.labelOf(d, A2), '"koin" (name service)');
  assert.strictEqual(M.labelOf(d, A3), '"fogata" app');
  assert.strictEqual(M.labelOf(d, PV), 'KOIN');
  assert.strictEqual(M.labelOf(d, 'constructor'), '');
  assert.strictEqual(M.labelOf({ labels: {} }, 'toString'), '');
});

test('page: escaped, official-only swap links, loads the helper first, only the data hosts it needs', () => {
  const s = src('js/market-note.js'), h = src('market.html');
  assert.match(s, /esc\(r\.name\)/);
  assert.match(s, /esc\(p\.title \|\| 'Untitled'\)/);
  assert.match(s, /esc\(p\.desc \|\| ''\)/);
  assert.ok(!/contract\.html|kwOpen|Try it/.test(s + h), 'no contract viewer, Open or Try it buttons (Carl 2026-12-04)');
  assert.match(s, /O\.isOfficial\('koinos', a\) \|\| !O\.isOfficial\('koinos', b\)/);
  assert.ok(!/innerHTML = [^;]*\$\{(?:u|r|p|e)\.(?:label|title|desc|id)\}/.test(s), 'chain text always goes through esc()');
  for (const id of ['kwSum', 'kwUp', 'kwFund', 'kwBusy', 'mnSum', 'mnRows']) assert.ok(h.includes(`id="${id}"`), id);
  assert.ok(h.indexOf('js/official-tokens.js') < h.indexOf('js/market-note.js'));
  assert.match(h, /connect-src 'self' https:\/\/raw\.githubusercontent\.com https:\/\/api\.koindx\.com https:\/\/api\.koinos\.io https:\/\/api\.koinosblocks\.com;/);
  assert.ok(!/<script src="https?:/.test(h), 'no outside scripts');
  assert.match(src('js/site-nav.js'), /\['market\.html', 'This week', /, 'in the menu');
  assert.ok(src('sitemap.xml').includes('https://afewpools.com/market.html'));
});

test('contract explainer: trust only from our own lists; a contract\'s claims about itself stay claims', () => {
  const up = (id, extra = {}) => ({ id, isNew: true, upgrades: 0, flags: null, ...extra });
  const data = {
    labels: {
      [A1]: { l: 'A Few Pools pool', kind: 'known', src: 'ours-pool' },
      [A2]: { l: 'KOIN', kind: 'known', src: 'official' },
      [A3]: { l: 'KOIN', kind: 'token' }, // a fake "KOIN" token
      [PV]: { l: 'fogata', kind: 'app' },
    },
    info: {
      [A2]: { token: true, n: 3, methods: [{ n: 'transfer', ro: false }, { n: 'balance_of', ro: true }, { n: 'symbol', ro: true }] },
      [A3]: { token: true, n: 4, methods: [{ n: 'transfer', ro: false }, { n: 'mint', ro: false }, { n: '<img src=x>', ro: false }, { n: 'balance_of', ro: true }] },
      [PV]: { pkg: 'fogata', n: 1, methods: [] },
    },
  };
  const ours = M.explain(up(A1, { isNew: false, upgrades: 3, flags: { up: true } }), data);
  assert.strictEqual(ours.level, 'ours');
  assert.ok(ours.checks.some(c => /changed 3 times/.test(c.t)) && ours.warnings.includes('Its code can be replaced; its own code decides who may do that.'), 'even our own contract gets the honest warnings');
  assert.ok(!ours.warnings.some(w => /Brand new/.test(w)) && ours.checks[0].ok === true);
  const real = M.explain(up(A2), data);
  assert.strictEqual(real.level, 'listed');
  assert.match(real.how, /swap it on our home page/);
  const fake = M.explain(up(A3), data);
  assert.strictEqual(fake.level, 'unknown', 'a token calling itself KOIN is not trusted');
  assert.match(fake.what, /calls itself "KOIN"/);
  assert.match(fake.how, /anyone can make a token called KOIN/);
  assert.ok(fake.checks.some(c => /First uploaded this week/.test(c.t)));
  assert.deepStrictEqual(fake.writes, ['transfer', 'mint'], 'junk function names dropped');
  assert.strictEqual(fake.reads, 1);
  assert.match(M.explain(up(PV), data).what, /^It calls itself a Fogata mining pool/, 'a claim, not a fact');
  assert.ok(fake.warnings.includes('Whoever controls this contract can replace its code.'), 'no flag still means the code can change');
  assert.strictEqual(M.explain(up(PV), data).level, 'unknown');
  const none = M.explain(up(ID(7)), { labels: { constructor: 1 }, info: {} });
  assert.strictEqual(none.level, 'unknown');
  assert.match(none.what, /know nothing about/);
  // the week view carries the card, built from the latest upload's flags
  const d = weekData(); d.uploads[1].flags = { up: true };
  const w = M.koinosWeek(d, T0 + 8 * D);
  assert.ok(w.uploads.every(u => u.about && u.about.what && u.about.safe && u.about.how));
  assert.ok(w.uploads.find(u => u.id === A1).about.warnings.some(x => /its own code decides/.test(x)));
});

test('page: the contracts list is look-only: a name, a pill and one short escaped line, no links (Carl 2026-12-04)', () => {
  const s = src('js/market-note.js'), h = src('market.html');
  assert.match(s, /<div class="kwLine">\$\{esc\(u\.about\.line\)\}<\/div>/);
  assert.match(s, /const who = \(id, label\) => \(label \? `<b>\$\{esc\(label\)\}<\/b>/);
  assert.ok(!/<details class="kwX"/.test(s), 'no long explainer cards');
  assert.match(h, /never send tokens to, or sign anything for, a contract you don't know/);
  assert.ok(!/\son[a-z]+=/i.test(h.replace(/<script[\s\S]*?<\/script>/g, '')), 'no inline handlers');
  const L = M.explain({ id: '1G8dvbYJuL6zmUwKe5DdqvuNyVHFhAhawM' }, { labels: {}, info: { '1G8dvbYJuL6zmUwKe5DdqvuNyVHFhAhawM': { pkg: 'club', n: 2, methods: [] } } }, null).line;
  assert.strictEqual(L, 'An app. Not checked by us.');
  assert.strictEqual(M.explain({ id: '1A5BmMqV5jN5zBrdkhQumAfDZBzXLPBeN9' }, { labels: {} }, null).line, 'Unknown. Not checked by us.');
});

test('a contract with no name yet falls back to the app name in its code (quoted, checked)', () => {
  assert.strictEqual(M.labelOf({ labels: {}, info: { [A1]: { pkg: 'baskets' } } }, A1), '"baskets" app');
  assert.strictEqual(M.labelOf({ labels: {}, info: { [A1]: { pkg: '<b>x' } } }, A1), '');
  assert.strictEqual(M.labelOf({ labels: {}, info: {} }, 'constructor'), '');
});

test('our other contracts (Baskets) show as Ours with their own wording; the stats job lists it', () => {
  const B = '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch';
  const a = M.explain({ id: B, isNew: true, upgrades: 0 }, { labels: { [B]: { l: 'A Few Pools Baskets', kind: 'known', src: 'ours' } }, info: {} });
  assert.strictEqual(a.level, 'ours');
  assert.match(a.what, /^A Few Pools Baskets: one of the A Few Pools contracts/);
  assert.ok(!a.warnings.some(w => /Brand new/.test(w)), 'ours: no "no track record" warning');
  assert.match(src('scripts/pool-stats.mjs'), /known\['175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch'\] = \{ l: 'A Few Pools Baskets', src: 'ours' \}/);
});

test('the bot address (Bot Guard) is labelled ours, read from pools-config feeTo', () => {
  const BOT = '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ';
  assert.ok(src('js/pools-config.js').includes(`feeTo: '${BOT}'`));
  assert.match(src('scripts/pool-stats.mjs'), /if \(FEE_TO\) known\[FEE_TO\] = \{ l: 'A Few Pools bot \(Bot Guard\)', src: 'ours-bot' \}/);
  const a = M.explain({ id: BOT, isNew: true, upgrades: 0 }, { labels: { [BOT]: { l: 'A Few Pools bot (Bot Guard)', kind: 'known', src: 'ours-bot' } } });
  assert.strictEqual(a.level, 'ours');
  assert.match(a.what, /Bot Guard/);
});

test('Koinos Fund: each proposal links to its page on the KFS site to vote (Carl 2026-12-04)', () => {
  assert.strictEqual(M.KFS, 'https://kfs.koinscan.com');
  assert.strictEqual(M.voteUrl({ id: 9 }), 'https://kfs.koinscan.com/projects/9');
  for (const bad of [{ id: '9"><script>' }, { id: 0 }, { id: -1 }, { id: 1.5 }, { id: '9' }, {}, null]) assert.strictEqual(M.voteUrl(bad), null, JSON.stringify(bad));
  const s = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'js', 'market-note.js'), 'utf8');
  assert.ok(s.includes('class="kwVote" href="${MN.voteUrl(p)}" target="_blank" rel="noopener noreferrer">Vote</a>'), 'Vote link opens in a new tab without opener');
});

test('KoinDX weekly trades: an older snapshot with no trade count never turns the all-time total into "this week" (Carl 2026-12-04)', () => {
  const D = 86400e3, t = Date.parse('2026-12-04T05:00:00Z');
  const hist = [
    { at: new Date(t - 7 * D).toISOString(), pairs: [{ id: 'A', vol: 100 }, { id: 'B', vol: 50 }] },       // before trade counts existed
    { at: new Date(t - 6 * D).toISOString(), pairs: [{ id: 'A', vol: 110, tx: 75000 }, { id: 'B', vol: 50 }] },
    { at: new Date(t).toISOString(), pairs: [{ id: 'A', vol: 160, tx: 75012 }, { id: 'B', vol: 60, tx: 30000 }] },
  ];
  const w = M.weekly(hist, { A: { s0: 'KOIN', s1: 'X' }, B: { s0: 'KOIN', s1: 'Y' } }, t);
  assert.strictEqual(w.vol, 70);
  assert.deepStrictEqual(w.rows.map(r => [r.id, r.vol, r.tx]), [['A', 60, 12], ['B', 10, 0]]);
  assert.strictEqual(w.tx, 12);
});

test('Koinos Fund: votes in KOIN, who gets paid next payout, replaced proposals flagged (Carl 2026-12-04, matches kfs.koinscan.com)', () => {
  const at = Date.parse('2026-12-31T12:00:00Z'), s = Date.parse('2026-10-01'), e = Date.parse('2027-03-01');
  const P = (id, title, votes, ask, extra = {}) => ({ id, title, status: 'active', votes, koinMonth: ask, start: s, end: e, firstSeen: null, ...extra });
  const data = weekData();
  data.fund = { unit: 'koin', payout: { at, budget: 277886 }, projects: [
    P(1, 'Ref On Me', 1984, 5000), P(3, 'Save the Funds', 90094, 100000000, { toFund: true }), P(6, 'KNode', 0, 30000),
    P(9, 'Infra docs (old)', 48837, 34000), P(10, 'Infra docs', 1449925, 34000, { desc: 'Replaces #9; please move votes to this corrected proposal.' }),
    P(11, 'Dev', 2435634, 35000), P(12, 'Armana', 1263987, 50000), P(13, 'Later', 5, 1000, { start: at + 1 }),
  ] };
  const w = M.koinosWeek(data, T0 + 8 * D);
  assert.deepStrictEqual(w.fund.map(p => p.id), [11, 10, 12, 3, 9, 1, 13, 6]);
  const g = Object.fromEntries(w.fund.map(p => [p.id, p.plan && [Math.round(p.plan.gets), p.plan.kind]]));
  assert.deepStrictEqual(g, { 11: [35000, 'full'], 10: [34000, 'full'], 12: [50000, 'full'], 3: [158886, 'fund'], 9: [0, 'out'], 1: [0, 'out'], 13: null, 6: [0, 'novotes'] });
  assert.strictEqual(w.fund.find(p => p.id === 9).replacedBy, 10);
  assert.strictEqual(w.fund.find(p => p.id === 10).replacedBy, null);
  assert.deepStrictEqual(w.payout, { at, budget: 277886 });
  // older saved data (raw contract totals) shows the same KOIN numbers
  const old = weekData(); old.fund = { projects: [P(11, 'Dev', 48712673.27, 35000)] };
  assert.strictEqual(Math.round(M.koinosWeek(old, T0 + 8 * D).fund[0].votes), 2435634);
  assert.strictEqual(M.koinosWeek(old, T0 + 8 * D).payout, null, 'no budget known: no guesses');
});

test('contract checks: ours from our own config (not the data file), uploader, function list, age; neutral "Not reviewed" (Carl 2026-12-04)', () => {
  const OWNER = '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU', POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', BASK = '175Wqv9SybhhC4j27wRYqFGRHmQ3k153Ch';
  const cfg = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'js', 'pools-config.js'), 'utf8');
  for (const a of [OWNER, POOL, BASK]) assert.ok(cfg.includes(`'${a}'`), 'test ids match pools-config: ' + a);
  const ours = { contract: POOL, baskets: BASK, owner: OWNER, feeTo: '17sSArs9dkLDbDjt9Vj3vjKz3Uw3o7pvQJ' };
  const OTHER = '1Naod2KPf1Y2ChVJVSCRXEz8VNzD2Absxx', X = '1G8dvbYJuL6zmUwKe5DdqvuNyVHFhAhawM';
  // old data with no "src": ours still shows as ours, from our own config
  assert.strictEqual(M.explain({ id: POOL }, { labels: { [POOL]: { l: 'A Few Pools pool', kind: 'known' } } }, ours).level, 'ours');
  assert.strictEqual(M.explain({ id: BASK }, { labels: {} }, ours).level, 'ours');
  // uploaded by our owner wallet = ours
  const mine = M.explain({ id: X, by: OWNER, isNew: true }, { labels: { [X]: { l: 'tournament', kind: 'app' } } }, ours);
  assert.strictEqual(mine.level, 'ours');
  assert.ok(mine.checks.some(c => c.ok === true && /owner wallet/.test(c.t)));
  // someone else's: neutral, with real checks
  const info = { [X]: { pkg: 'club', n: 3, methods: [{ n: 'join', ro: false }, { n: 'get_info', ro: true }, { n: 'leave', ro: false }] } };
  const theirs = M.explain({ id: X, by: OTHER, byCount: 4, isNew: true, upgrades: 2 }, { labels: {}, info }, ours);
  assert.strictEqual(theirs.level, 'unknown');
  assert.match(theirs.safe, /^Not reviewed\./);
  assert.deepStrictEqual(theirs.checks.map(c => c.ok), [null, null, true, null, null]);
  assert.match(theirs.checks[1].t, /^Uploaded by 1Naod…bsxx, who uploaded 4 contracts this week\.$/);
  assert.match(theirs.checks[2].t, /3 \(1 free look-ups, 2 actions\)/);
  assert.strictEqual(theirs.brief, '3 functions · new · changed 2× · uploader made 4');
  const bare = M.explain({ id: X, abi: false }, { labels: {} }, ours);
  assert.ok(bare.checks.some(c => c.ok === false && /no list of functions/.test(c.t)));
  // a data file can never make something "ours" by itself claiming our owner as a label
  assert.strictEqual(M.explain({ id: X, by: OTHER }, { labels: { [X]: { l: 'A Few Pools', kind: 'app' } } }, ours).level, 'unknown');
  // koinosWeek carries the uploader and counts their uploads
  const d = weekData(); d.uploads.forEach(u => { u.by = OTHER; });
  const w = M.koinosWeek(d, T0 + 8 * D, ours);
  assert.ok(w.uploads.every(u => u.by === OTHER && u.byCount === 2));
});

test('uploader check: our own addresses and self-uploads read plainly', () => {
  const ours = { contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', owner: '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU' };
  const a = M.explain({ id: ours.contract, by: ours.contract }, { labels: {} }, ours);
  assert.ok(a.checks.some(c => c.ok === true && c.t === 'Uploaded by one of our own addresses.'));
  const X = '1G8dvbYJuL6zmUwKe5DdqvuNyVHFhAhawM';
  assert.ok(M.explain({ id: X, by: X }, { labels: {} }, ours).checks.some(c => /its own address/.test(c.t)));
});

test('Knode Games contracts: known and checked with their names, never "Ours" (Carl 2026-12-04: separate from A Few Pools)', () => {
  const desk = '1FKTpXBhhHEbu5vVchM8UsVbAvPArJsRmR';
  const ours = { contract: '17JXKTCKbhAemkUnU7414frEXBj2X6DebR', owner: '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU' };
  assert.strictEqual(M.labelOf({ labels: {} }, desk), 'Knode Games swap (desk)');
  const a = M.explain({ id: desk }, { labels: {} }, ours);
  assert.strictEqual(a.level, 'known');
  assert.ok(a.checks[0].ok === true && /Knode Games/.test(a.checks[0].t));
  assert.ok(!/A Few Pools|Ours|same owner/i.test(a.what + a.safe + a.how), 'not tied to A Few Pools');
  // only these addresses: another contract from the same wallet is not marked
  assert.strictEqual(M.explain({ id: '1G8dvbYJuL6zmUwKe5DdqvuNyVHFhAhawM', by: '1635QUrBNDp7WqmFkRvrkGwjJXTtFvH717' }, { labels: {} }, ours).level, 'unknown');
  for (const id of Object.keys(M.KNODE)) assert.ok(/^[1-9A-HJ-NP-Za-km-z]{33,34}$/.test(id), id);
});

test('phone app: This week keeps its slot in the More sheet; the removed contract viewer has none', () => {
  const a = src('js/app.js');
  assert.match(a, /\['market\.html', 'This week', '[^']+', I\.week\]/);
  assert.ok(!a.includes('contract.html'));
});
