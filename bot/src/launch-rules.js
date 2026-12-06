// User-launched pairs, the bot's part (Carl, 2026-12-06: "why wouldn't the bot trade on launched pools? its mainly
// doing loops which is extracting value for ourselves"). Copy of the site's js/launch-rules.js lists, because the bot
// updater installs only bot/ (a test keeps the two the same).
// A token may join loops through the code scan if it runs the Koinos Tools launch template AND: its code is locked
// (the owner can never upload new code), the upload permission flag is on (so the chain really asks the token before
// any upload), the template name matches, its decimals are sane, and its buy and sell tax are both zero (a taxed
// token would make every loop's price math wrong; the template lets a tax only go down, so zero stays zero).
// Tokens Carl verified himself (OWNER_VERIFIED: { id, code, ... }) join the same code scan, and only while they still
// run exactly the code he checked (so they too are re-read before every trade and need the Bot Guard live).
const TEMPLATE_NAME = 'koinos-tools-launch-token/1';
const TEMPLATE_CODE = Object.freeze(['f1e6c0ef417fec6c44ff50baf82dc7e466b1d73f4bf4760cb63570302bd33fc4']);
const OWNER_VERIFIED = Object.freeze([]);
const READ_ABI = require('./launch-token-abi.json');

// info = { hash, uploadFlag, settings } from chain.launchInfo
function botOk(info) {
  const i = info || {}, s = i.settings;
  if (!TEMPLATE_CODE.includes(String(i.hash || '')) || i.uploadFlag !== true || !s) return false;
  if (s.template !== TEMPLATE_NAME || s.code_locked !== true) return false;
  const dec = Number(s.decimals);
  if (!Number.isInteger(dec) || dec < 0 || dec > 18) return false;
  return !Number(s.buy_tax_bps || 0) && !Number(s.sell_tax_bps || 0);
}
// a token Carl verified, still running the code he checked
const verifiedCode = (id, hash) => OWNER_VERIFIED.some(t => t.id === id && String(t.code || '') === String(hash || '') && /^[0-9a-f]{64}$/.test(String(hash || '')));

module.exports = { TEMPLATE_NAME, TEMPLATE_CODE, OWNER_VERIFIED, READ_ABI, botOk, verifiedCode };
