'use strict';
// Audit Bot red-team (WEB ATTACKER) test, A Few Pools commit 89c4f22.
// Attack: service-worker downgrade. sw.js stores every same-origin GET under its full URL (js/x.js?v=OLD,
// js/x.js?v=NEW, /?source=app, /, ...) and never removes old copies inside the 'afp-v4' cache. When the network
// request fails it answers with caches.match(req, { ignoreSearch: true }) (sw.js:35), which per the Cache spec
// returns the FIRST entry whose URL matches without the query string, i.e. the OLDEST copy, even when the exact
// newer URL is in the cache. An attacker on the victim's network (public Wi-Fi) only has to block afewpools.com
// (DNS/TCP reset; no TLS break needed) while letting api.koinos.io / wallets through: the returning user gets the
// oldest saved app (oldest index.html, oldest terms-gate.js, oldest pools.js/swap.js) and can still sign real
// transactions with it. sw.js:3 promises the opposite ("a security fix reaches every phone at once"). Today the
// oldest copies in afp-v4 date from 2026-12-01 (before Terms 1.5, commit 19391a3), so the old Terms text is served;
// any future security fix shipped without a cache-name bump is undone by blocking the origin.
// Asserts the SAFE behaviour: offline, the newest saved copy of a file is served (never an older version).
// Fails if the attack works.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const ORIGIN = 'https://afewpools.com';

// Cache / CacheStorage with the spec's ordering: put() removes the exact-URL entry and appends the new one;
// match() returns the first entry in list order that matches (ignoring the query string when asked).
function makeCaches() {
  const abs = r => new URL(typeof r === 'string' ? r : r.url, ORIGIN + '/sw.js').href;
  const strip = u => { const x = new URL(u); x.search = ''; x.hash = ''; return x.href; };
  class FakeCache {
    constructor() { this.list = []; }
    async put(req, res) { const u = abs(req); this.list = this.list.filter(e => e.url !== u); this.list.push({ url: u, res }); }
    async addAll() {}
    async match(req, opt = {}) {
      const u = abs(req);
      const hit = this.list.find(e => (opt.ignoreSearch ? strip(e.url) === strip(u) : e.url === u));
      return hit ? hit.res : undefined;
    }
  }
  const store = new Map();
  return {
    async open(n) { if (!store.has(n)) store.set(n, new FakeCache()); return store.get(n); },
    async keys() { return [...store.keys()]; },
    async delete(n) { return store.delete(n); },
    async match(req, opt) { for (const c of store.values()) { const r = await c.match(req, opt); if (r) return r; } return undefined; },
  };
}

function loadSw() {
  const handlers = {};
  let online = true;
  const bodies = new Map(); // url -> body the server currently returns
  const resp = body => ({ ok: true, status: 200, type: 'basic', redirected: false, body, clone() { return resp(body); } });
  const ctx = {
    console, URL, Promise,
    caches: makeCaches(),
    location: new URL(ORIGIN + '/sw.js'),
    addEventListener: (t, f) => { handlers[t] = f; },
    skipWaiting: () => Promise.resolve(), clients: { claim: () => Promise.resolve() },
    fetch: async req => { if (!online) throw new TypeError('Failed to fetch'); return resp(bodies.get(req.url)); },
  };
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'), ctx, { filename: 'sw.js' });
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
  async function get(rel, mode = 'no-cors') {
    const req = { method: 'GET', url: new URL(rel, ORIGIN + '/').href, mode };
    let p = null;
    handlers.fetch({ request: req, respondWith: x => { p = x; } });
    assert.ok(p, 'harness: sw.js did not answer a same-origin GET');
    const r = await p; await flush();
    return r && r.body;
  }
  return { get, bodies, setOnline: v => { online = v; } };
}

test('attack: with the origin blocked, a script request must get the NEWEST saved copy, not an older version', async () => {
  const sw = loadSw();
  // visit 1 (older release) and visit 2 (current release, with a security fix), both online
  sw.bodies.set(ORIGIN + '/js/terms-gate.js?v=OLD', 'OLD terms-gate (Terms 1.4)');
  assert.strictEqual(await sw.get('js/terms-gate.js?v=OLD'), 'OLD terms-gate (Terms 1.4)');
  sw.bodies.set(ORIGIN + '/js/terms-gate.js?v=NEW', 'NEW terms-gate (Terms 1.5, security fix)');
  assert.strictEqual(await sw.get('js/terms-gate.js?v=NEW'), 'NEW terms-gate (Terms 1.5, security fix)');
  // attacker blocks afewpools.com; the current page asks for the NEW script
  sw.setOnline(false);
  const got = await sw.get('js/terms-gate.js?v=NEW');
  assert.strictEqual(got, 'NEW terms-gate (Terms 1.5, security fix)',
    `ATTACK SUCCEEDED (service-worker downgrade): offline the page asked for terms-gate.js?v=NEW and got "${got}" (sw.js ignoreSearch fallback returns the oldest cached version)`);
});

test('attack: with the origin blocked, opening the site must not load an older saved index.html', async () => {
  const sw = loadSw();
  // the installed app opens ./?source=app (manifest start_url) with an older release; later a normal visit to ./
  sw.bodies.set(ORIGIN + '/?source=app', '<html>OLD release</html>');
  await sw.get('./?source=app', 'navigate');
  sw.bodies.set(ORIGIN + '/', '<html>NEW release</html>');
  await sw.get('./', 'navigate');
  sw.setOnline(false);
  const got = await sw.get('./', 'navigate');
  assert.strictEqual(got, '<html>NEW release</html>',
    `ATTACK SUCCEEDED (service-worker downgrade): offline navigation to ./ served "${got}" although the newer ./ is cached`);
});
