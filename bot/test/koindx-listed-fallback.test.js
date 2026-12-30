// 2026-12-30: KoinDX's servers gave 502 for hours. Its token list (which tokens KoinDX lists) is also published in
// KoinDX's public GitHub repository: the bot reads it from there when tokens.koindx.com is down.
const test = require('node:test');
const assert = require('node:assert');
const { fetchListed, resetListedCache } = require('../src/bot');

const A = '1Atokenaaaaaaaaaaaaaaaaaaaaaaaaaa';
function withFetch(fn, body) {
  return async () => {
    const orig = global.fetch, seen = [];
    global.fetch = async url => { seen.push(String(url)); return fn(String(url)); };
    try { resetListedCache(); await body(seen); } finally { global.fetch = orig; resetListedCache(); }
  };
}

test('tokens.koindx.com down: the list comes from KoinDX\'s GitHub repository', withFetch(
  url => url.startsWith('https://tokens.koindx.com/') ? { ok: false, status: 502, json: async () => ({}) }
    : url === 'https://raw.githubusercontent.com/koindx/token-list/main/src/tokens/mainnet.json' ? { ok: true, json: async () => ({ tokens: [{ address: 'koin' }, { address: A, symbol: 'AAA' }] }) }
    : { ok: false, status: 404, json: async () => ({}) },
  async seen => {
    const s = await fetchListed();
    assert.ok(s.has(A));
    assert.ok(seen[0].startsWith('https://tokens.koindx.com/'), 'KoinDX\'s own server is asked first');
  }));

test('both down, or a list with no tokens: only KOIN and VHP count as listed', withFetch(
  url => url.includes('github') ? { ok: true, json: async () => ({ tokens: [{ address: 'koin' }] }) } : { ok: false, status: 502, json: async () => ({}) },
  async () => { assert.deepStrictEqual([...(await fetchListed())].sort(), ['koin', 'vhp']); }));

test('KoinDX\'s own server answers: GitHub is not asked', withFetch(
  url => url.startsWith('https://tokens.koindx.com/') ? { ok: true, json: async () => ({ tokens: [{ address: A }] }) } : { ok: false, status: 500, json: async () => ({}) },
  async seen => { assert.ok((await fetchListed()).has(A)); assert.ok(seen.every(u => u.startsWith('https://tokens.koindx.com/'))); }));
