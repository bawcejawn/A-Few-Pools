// The pool v5 upload runbook tells the owner which exact lines and buttons to look for. On upload day a line that the
// script no longer prints would stop him for nothing (or hide a real problem), so each one must exist in the code.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const doc = read('docs/pool-v5-upload.md').replace(/\s+/g, ' '), deploy = read('contracts/pool/deploy.js'), html = read('index.html');

test('every status line the runbook asks for is printed by deploy.js', () => {
  const lines = { // line in the runbook: how deploy.js writes it
    'upgrade delay (48 h up to v4, 24 h from v5): ON (for good)': ['upgrade delay (48 h up to v4, 24 h from v5): ${', "'ON (for good)'"],
    'Upgrade announcement: none open': ['Upgrade announcement: ${', "'none open'"],
    'Paused: YES': ['Paused: ${', "'YES ("],
    'Pending owner: none': ['Pending owner: ${', "'none'"],
    'Waiting fee settings: none': ['Waiting fee settings: ${'],
    'Waiting Share lock: none': ['Waiting Share lock: ${'],
    'Guardian (pause only): none': ["Guardian (pause only): ${guardian || 'none'}"],
    'Share lock contract: none': ["Share lock contract: ${shareLock || 'none'}"],
    'Safety limits: off': ['Safety limits: ${', ": 'off'"],
    'Paused tokens: none': ['Paused tokens: ${', ": 'none'"],
    'Fee settings:': ['Fee settings: ${'],
    'MATCHES BUILD': ["'MATCHES BUILD'"], 'DIFFERENT from this build': ['DIFFERENT from this build'], 'not named': ["'not named (pool v4"],
    'PREFLIGHT OK': ['PREFLIGHT OK'], CONFIRMED: ['CONFIRMED'],
  };
  for (const [line, parts] of Object.entries(lines)) {
    assert.ok(doc.includes(line), 'runbook: ' + line);
    for (const p of parts) assert.ok(deploy.includes(p), 'deploy.js: ' + p);
  }
});

test('every Owner page button the runbook names exists, and the bot is updated before the upload', () => {
  for (const b of ['Announce upgrade', 'Send prepared upgrade', 'Cancel upgrade', 'Switch the waiting setting on']) {
    assert.ok(doc.includes(b), 'runbook: ' + b); assert.ok(html.includes(`>${b}</button>`), 'page: ' + b);
  }
  assert.ok(doc.indexOf('The bot already runs the version that knows v5') > 0 && doc.indexOf('The bot already runs') < doc.indexOf('## Steps'));
});
