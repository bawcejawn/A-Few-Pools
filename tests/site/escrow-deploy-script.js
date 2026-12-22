// Loads contracts/escrow/deploy.js for the site tests: its koilib is the site's own copy (contracts/escrow/node_modules is
// not installed there). The caller has loaded vendor/koilib-9.4.1.min.js. Never sends anything by itself.
const Module = require('module');
const path = require('path');
exports.deployScript = () => {
  const real = Module._load;
  Module._load = function (id, ...rest) {
    if (id === 'koilib') return { Provider: globalThis.Provider, Signer: globalThis.Signer, Contract: globalThis.Contract, Transaction: globalThis.Transaction, utils: globalThis.utils };
    return real.call(this, id, ...rest);
  };
  try { return require(path.join(__dirname, '..', '..', 'contracts', 'escrow', 'deploy.js')); } finally { Module._load = real; }
};
