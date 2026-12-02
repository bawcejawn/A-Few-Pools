// The Koinos protoc plugins read their input with one readFileSync(stdin), which
// fails with EAGAIN when protoc's pipe isn't ready yet (the CI build flake).
// This rewrites that one call into a loop that waits and retries. Safe to run twice.
const fs = require('fs'), path = require('path');
const files = ['@koinos/as-proto-gen/lib/index.js', '@koinos/abi-proto-gen/lib/index.js', '@koinos/as-gen/lib/index.js'];
const from = 'fs.readFileSync(process.stdin.fd)';
const to = '(() => { const c = []; const b = Buffer.alloc(65536); for (;;) { let n; try { n = fs.readSync(process.stdin.fd, b, 0, b.length, null); } catch (e) { if (e.code === "EAGAIN") { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); continue; } if (e.code === "EOF") break; throw e; } if (n === 0) break; c.push(Buffer.from(b.subarray(0, n))); } return Buffer.concat(c); })()';
let n = 0;
for (const f of files) {
  const p = path.join(__dirname, '..', 'node_modules', f);
  if (!fs.existsSync(p)) continue;
  const s = fs.readFileSync(p, 'utf8');
  if (s.includes(from)) { fs.writeFileSync(p, s.split(from).join(to)); n++; }
}
console.log('fix-stdin: patched', n, 'file(s)');
