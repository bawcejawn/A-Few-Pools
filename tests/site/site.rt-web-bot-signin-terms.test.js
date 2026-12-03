'use strict';
// Audit Bot red-team (WEB ATTACKER) test, A Few Pools commit 89c4f22.
// Attack: a wallet connection without the Terms gate. bot.html loads kondor-js and its "Owner sign-in" button calls
// kondor.getAccounts() directly (dashboard.js:15-24). bot.html does not load js/terms-gate.js at all, so any visitor
// (a link to afewpools.com/bot.html) is asked by Kondor to share accounts with afewpools.com without ever seeing
// the Terms. Kondor then remembers afewpools.com as an allowed site. The project rule is: the Terms gate runs before
// EVERY wallet connection and fails closed (terms-gate.js:1-3, tests/site/terms-gate.test.js).
// Impact is low (read-only, no transaction from bot.html), but it is a connect path the gate does not cover.
// Asserts the SAFE behaviour: with the gate missing or refusing, the button does not ask Kondor for accounts.
// Fails if the attack works.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');

async function signIn(gate) {
  const els = {};
  const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', className: '', hidden: false, href: '', onclick: null });
  let asked = 0;
  const ctx = {
    console, setInterval: () => 0, setTimeout, Date, Promise,
    atob: s => Buffer.from(s, 'base64').toString('binary'), btoa: s => Buffer.from(s, 'binary').toString('base64'),
    document: { getElementById: el },
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' }),
    kondor: { getAccounts: async () => { asked++; return [{ address: '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU' }]; } },
    POOLS_CONFIG: { owner: '1AWBxG97KSXZmeYKRTX8LnCRY9g3R8wjSU' },
  };
  if (gate) ctx.TermsGate = gate;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'dashboard.js'), 'utf8'), ctx, { filename: 'dashboard.js' });
  assert.strictEqual(typeof el('ownerSignIn').onclick, 'function', 'harness: dashboard.js no longer wires ownerSignIn (re-check)');
  await el('ownerSignIn').onclick();
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
  return asked;
}

test('attack: bot.html owner sign-in must not connect Kondor without the Terms gate', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'bot.html'), 'utf8');
  const missing = await signIn(null); // bot.html as shipped: no terms-gate.js
  const refused = await signIn({ connect: async () => false, beforeSend: async () => false });
  assert.ok(missing === 0 && refused === 0,
    `ATTACK SURFACE (Terms gate skipped): bot.html asked Kondor for accounts ${missing}x with no gate loaded and ${refused}x with the gate refusing (bot.html loads terms-gate.js: ${/terms-gate\.js/.test(html)})`);
});
