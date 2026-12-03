// The Ethereum swap tab builds its transactions with a small encoder of our own (js/eth-abi.js). This test builds
// every route both ways, with ours and with Uniswap's official SDKs (the earlier version of the tab, kept as
// eth-swap-sdk-reference.js), and fails unless the bytes are identical.
// load a browser IIFE file into a fresh fake window and return what it exposes
const fs = require('fs'), vm = require('vm');
function load(files, extra = {}) {
  const win = Object.assign({ POOLS_CONFIG: { ethFeeTo: '0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb' } }, extra);
  const ctx = { window: win, document: { addEventListener() {}, getElementById() { return null; } }, location: { search: '' }, URLSearchParams, console, BigInt, setTimeout, fetch: () => { throw new Error('no network in test'); } };
  vm.createContext(ctx);
  for (const f of files) vm.runInContext(fs.readFileSync(f, 'utf8'), ctx);
  return win;
}
const { ethers } = require('ethers');
const { RoutePlanner, CommandType } = require('@uniswap/universal-router-sdk');
const { V4Planner, Actions } = require('@uniswap/v4-sdk');
const ref = load([__dirname + '/eth-swap-sdk-reference.js'], { EthKit: { ethers, RoutePlanner, CommandType, V4Planner, Actions } }).EthSwap;
const mine = load([__dirname + '/../../js/eth-abi.js', __dirname + '/../../js/eth-swap.js']).EthSwap;
const FEE = '0xa7EDEaD00cA59C8Ef6c83Db9A328c5Af985B52Cb';
let n = 0, bad = 0;
for (const [from, to] of [['ETH','vKOIN'],['USDT','vKOIN'],['USDC','vKOIN'],['vKOIN','ETH'],['vKOIN','USDT'],['vKOIN','USDC']]) {
  const dec = { ETH: 18n, USDT: 6n, USDC: 6n, vKOIN: 8n }[from];
  const amt = 1234n * 10n ** dec / 10n, fee = amt / 1000n, main = amt - fee;
  // every route the old version knew (a superset of the new list), built both ways
  for (const r of ref.routes(from, to)) {
    const q = { from, to, amt, fee, main, best: r };
    const a = ref.buildPlan(q, 987654321n, FEE), b = mine.buildPlan(q, 987654321n, FEE);
    const same = a.commands === b.commands && a.inputs.length === b.inputs.length && a.inputs.every((x, i) => x.toLowerCase() === b.inputs[i].toLowerCase());
    n++; if (!same) { bad++; console.log('DIFF', from, to, JSON.stringify(r), '\n ref', a.commands, a.inputs.map(x => x.slice(0, 80)), '\n new', b.commands, b.inputs.map(x => x.slice(0, 80))); }
  }
}
// the outer execute() call, against ethers
const AB = require(__dirname + '/../../js/eth-abi.js');
const iface = new ethers.Interface(['function execute(bytes commands,bytes[] inputs,uint256 deadline) payable', 'function quoteExactInputSingle(((address,address,uint24,int24,address),bool,uint128,bytes))', 'function approve(address,address,uint160,uint48)']);
const ex1 = iface.encodeFunctionData('execute', ['0x0b0010', ['0x1234', '0x', '0xabcdef'], 1700000000]);
const ex2 = AB.call('0x3593564c', ['bytes', 'bytes[]', 'uint256'], ['0x0b0010', ['0x1234', '0x', '0xabcdef'], 1700000000]);
const k = ['0xa50ad3a559A10f384a5bB2e27516f63E0B937b1A', '0xdAC17F958D2ee523a2206206994597C13D831ec7', 10000, 200, '0x0000000000000000000000000000000000000000'];
const q1 = iface.encodeFunctionData('quoteExactInputSingle', [[k, true, 5000n, '0x']]);
const q2 = AB.call('0xaa9d21cb', ['((address,address,uint24,int24,address),bool,uint128,bytes)'], [[k, true, 5000n, '0x']]);
const p1 = iface.encodeFunctionData('approve', [k[1], '0x66a9893cc07d91d95644aedd05d03f95e1dba8af', 5000n, 1700000000]);
const p2 = AB.call('0x87517c45', ['address', 'address', 'uint160', 'uint48'], [k[1], '0x66a9893cc07d91d95644aedd05d03f95e1dba8af', 5000n, 1700000000]);
for (const [x, y, w] of [[ex1, ex2, 'execute'], [q1, q2, 'v4 quote'], [p1, p2, 'permit2 approve']]) { n++; if (x.toLowerCase() !== y.toLowerCase()) { bad++; console.log('DIFF', w); } }
// AB-026: for a token input, the fee is a plain Permit2 transfer of that token to the fee address (first command
// 0x02 with token, fee address, fee): no fee swap, so a moved fee pool can never make the swap fail. ETH input: a
// plain ETH transfer (0x05).
for (const from of ['USDT', 'USDC', 'vKOIN', 'ETH']) {
  const to = from === 'vKOIN' ? 'USDT' : 'vKOIN';
  const q = { from, to, amt: 1000000n, fee: 1000n, main: 999000n, best: mine.routes(from, to)[0] };
  const pl = mine.buildPlan(q, 1n, FEE);
  const want = from === 'ETH' ? '0x05' : '0x02';
  const tok = { USDT: '0xdAC17F958D2ee523a2206206994597C13D831ec7', USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', vKOIN: '0xa50ad3a559A10f384a5bB2e27516f63E0B937b1A', ETH: '0x0000000000000000000000000000000000000000' }[from];
  const exp = ethers.AbiCoder.defaultAbiCoder().encode(['address', 'address', 'uint256'], [tok, FEE, 1000n]).toLowerCase();
  n++; if (!(pl.commands.slice(0, 4) === want && pl.inputs[0].toLowerCase() === exp && !pl.commands.slice(4).includes('0c'))) { bad++; console.log('DIFF fee is a plain transfer (AB-026)', from, pl.commands); }
}
console.log(`${n - bad}/${n} identical`);
process.exit(bad ? 1 : 0);
