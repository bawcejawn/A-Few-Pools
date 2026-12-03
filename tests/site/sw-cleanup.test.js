// AB-027: caching a new ?v= of a file removes the older stamped copies of that path (they are never served).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const O = 'https://afewpools.com';

test('a new ?v= copy replaces older stamped copies of the same file in the cache', async () => {
  const entries = new Map();
  const cache = {
    async put(r, res) { entries.set(new URL(typeof r === 'string' ? r : r.url, O + '/').href, res); },
    async keys() { return [...entries.keys()].map(url => ({ url })); },
    async delete(r) { return entries.delete(r.url); },
    async match(r) { return entries.get(new URL(typeof r === 'string' ? r : r.url, O + '/').href); },
  };
  const handlers = {};
  const resp = b => ({ ok: true, status: 200, type: 'basic', redirected: false, body: b, clone() { return resp(b); } });
  const ctx = { URL, Promise, console, location: new URL(O + '/sw.js'), addEventListener: (t, f) => { handlers[t] = f; },
    caches: { open: async () => cache, match: (r) => cache.match(r), keys: async () => [], delete: async () => true },
    fetch: async r => resp(r.url) };
  ctx.self = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'sw.js'), 'utf8'), ctx);
  const get = async u => { let p; handlers.fetch({ request: { method: 'GET', url: O + '/' + u, mode: 'no-cors' }, respondWith: x => { p = x; } }); await p; for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
  await get('js/a.js?v=1'); await get('js/a.js?v=2'); await get('js/b.js?v=1');
  assert.deepStrictEqual([...entries.keys()].sort(), [O + '/js/a.js', O + '/js/a.js?v=2', O + '/js/b.js', O + '/js/b.js?v=1']);
});
