// AB-107: may the bot's key sign a transfer of this token outside the loops (withdraw-bot.bat, rescue-bot.bat)?
// A token's own transfer code runs inside the transaction the bot signs. A plain wallet's signature lets that code
// move the bot's other tokens (KOIN.transfer from the bot passes check_authority), unless the Bot Guard is on.
// So, as in the loops: Guard on, or the token runs exactly the code that was checked (the AB-068 list below, the
// bot's own pin in data/code-pins.json, or a hash Carl accepted under loops.codePins in config.json), read on
// chain right before signing. Anything that cannot be read counts as "not checked" (fail closed).
const fs = require('fs');
const path = require('path');
const { ADDR } = require('./chain');

const VETH = '1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG', VUSDT = '12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh', VUSDC = '1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj';
// KOIN and VHP are system tokens (their code is the chain's own)
const SYSTEM_TOKENS = new Set(['koin', 'vhp', ADDR.KOIN, ADDR.VHP]);
// AB-068: with the Bot Guard OFF, a live loop may only pass through these tokens, and only while each runs exactly this
// code (read on chain again right before signing). Read from api.koinos.io and api.koinosblocks.com on 2026-12-10.
const GUARD_OFF_CODE = Object.freeze({
  '17t977jJZ7DYKPQsjqtStbpvmde1DditXW': 'ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc', // UP
  [VETH]: '51a5dd3628dd1e6f37a361f9e3bb7b2c4d0aa1d588c59922c282c63bd6dc73e7',
  [VUSDT]: 'e7015d50bdf5cf1efc1e515084c55d9d1b2d888080b55e8480afea156375657b',
  [VUSDC]: '525de7bfde894132d20859c6ab0dbf8b6f5c9823f8f627f7624b710dce6fd14d',
});
// AB-205/133: the contracts the bot sends its money into are held to code fixed HERE, never to "whatever it ran the
// first time the bot looked". All read from api.koinos.io and api.koinosblocks.com on 2026-12-21.
const ROUTER_CODE = 'a835153f9259c73bc35cc4fd22027402fb2e3891d450f22d1719b4419c875fdf'; // the KoinDX router (ADDR.PERIPHERY)
const PAIR_CODE = 'a3ca71ad5ca801080265aeec7842a1d51c1d220e6461c72a98344f49b8e5a532'; // every KoinDX pair, the VHP pair too
// the reviewed builds of our own pool contract, the same list as js/code-pin.js PINS.contract (a test keeps them equal).
// A new pool build must be added here, and the bot updated, BEFORE it is uploaded: until then the bot leaves our pools alone.
const POOL_BUILDS = Object.freeze([
  'a8cf1a548de1750484714fa2d55fe87eaf651f336c5766f2a7dbde0800638c7f', // v4, live on 17JXKT
  '1ffc3bbffdfe8cc2ac2d86264691a1a9b15638e5335703aeea53f47be14cad73', // v5
]);
const HEX64 = /^[0-9a-f]{64}$/;

// the bot's own pins (data/code-pins.json, written by the loops); {} when there is no readable file
function readPins(dataDir) {
  if (!dataDir) return {};
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dataDir, 'code-pins.json'), 'utf8'));
    return (j && j.tokens && typeof j.tokens === 'object') ? j.tokens : {};
  } catch (e) { return {}; }
}

// null when the token may be sent with the bot's key now, else the reason (plain words, for Carl)
async function tokenCodeCheck({ chain, bot, id, label = id, pins = {}, accept = {}, guardOn }) {
  if (SYSTEM_TOKENS.has(id)) return null;
  if (guardOn === undefined) {
    guardOn = false;
    if (chain && typeof chain.guardActive === 'function') {
      try { guardOn = (await chain.guardActive(bot, { strict: true })) === true; } catch (e) { guardOn = false; }
    }
  }
  if (guardOn) return null;
  if (!chain || typeof chain.codeHash !== 'function') return `could not read ${label}'s contract code, and the Bot Guard is not on.`;
  let h;
  try { h = String((await chain.codeHash(id)) || '').toLowerCase(); } catch (e) { h = ''; }
  if (!HEX64.test(h)) return `could not read ${label}'s contract code just now, and the Bot Guard is not on. Try again in a minute.`;
  const own = Object.prototype.hasOwnProperty;
  if (own.call(GUARD_OFF_CODE, id) && GUARD_OFF_CODE[id] === h) return null;
  const pin = own.call(pins, id) ? pins[id] : null;
  if (pin && pin.hash === h) return null;
  if (accept && own.call(accept, id) && String(accept[id]).toLowerCase() === h) return null;
  return pin || own.call(GUARD_OFF_CODE, id)
    ? `${label} no longer runs the contract code the bot checked (now ${h.slice(0, 12)}…), and the Bot Guard is not on. Its new code would run with the bot's signature and could move the bot's KOIN.`
    : `the bot has never checked ${label}'s contract code (code ${h.slice(0, 12)}…), and the Bot Guard is not on. Its code would run with the bot's signature and could move the bot's KOIN.`;
}

module.exports = { SYSTEM_TOKENS, GUARD_OFF_CODE, ROUTER_CODE, PAIR_CODE, POOL_BUILDS, readPins, tokenCodeCheck };
