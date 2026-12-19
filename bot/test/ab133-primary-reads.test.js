// AB-133 (audit 2026-12-18): code pins and other safety reads (codeHash, isContract, launchInfo, owner fees and
// pool reserves for compounding, the peg check's balances, receipts) come from the FIRST rpc node only. When it is
// down they fail (the bot waits); they never fall over to a second node that could lie.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { makeChain } = require('../src/chain');

const TOKEN = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh';
const POOL = '17JXKTCKbhAemkUnU7414frEXBj2X6DebR';

test('AB-133: with the first node down, the safety reads fail instead of asking the second node', async () => {
  const dead = http.createServer(); await new Promise(r => dead.listen(0, '127.0.0.1', r)); const deadPort = dead.address().port; await new Promise(r => dead.close(r));
  // the second node answers everything (as a liar would)
  let asked = 0;
  const liar = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { asked++; const j = JSON.parse(b); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { value: { hash: '0x1220' + 'a'.repeat(64) }, result: '' } })); }); });
  await new Promise(r => liar.listen(0, '127.0.0.1', r));
  const chain = makeChain([`http://127.0.0.1:${deadPort}`, `http://127.0.0.1:${liar.address().port}`]);
  try {
    await assert.rejects(chain.codeHash(TOKEN), 'codeHash');
    await assert.rejects(chain.isContract(TOKEN), 'isContract');
    await assert.rejects(chain.launchInfo(TOKEN), 'launchInfo');
    await assert.rejects(chain.ownFees(POOL, [[TOKEN, 'koin']]), 'ownFees');
    await assert.rejects(chain.primaryBalance(TOKEN, POOL), 'primaryBalance');
    await assert.rejects(chain.waitIncluded('0x1220ab', 1500), 'waitIncluded');
  } finally { liar.close(); }
});

test('AB-133: the peg check reads the pair balances with primaryBalance when the chain has it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'bot.js'), 'utf8');
  const fn = src.slice(src.indexOf('async pegOnChain('), src.indexOf('async ownPoolsNow('));
  assert.match(fn, /this\.chain\.primaryBalance \|\| this\.chain\.balance/);
  assert.doesNotMatch(fn, /this\.chain\.balance\(t, p\.id\)/);
});
