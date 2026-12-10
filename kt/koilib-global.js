// Copied from Koinos Tools (github.com/bawcejawn/Koinos-Tools, MIT licence, see kt/LICENSE) at commit 47f77f3b23ad4e793d04fa64d4d2fcecf1d950c7 (kt/SOURCE) by scripts/kt-sync.mjs. A Few Pools changes are marked "A Few Pools change".
// Lets browser modules write `import { Contract } from 'koilib'`, the same as in Node.
// The page loads koilib's own browser bundle (lib/koilib/koinos.min.js, built by
// scripts/build-site.js from the pinned npm package) first; it puts koilib on window.
// An import map in the page points the name 'koilib' at this file.

const { Contract, Provider, Serializer, Signer, Transaction, utils } = globalThis;
if (!Contract || !Provider || !Serializer || !Transaction || !utils) {
  throw new Error('koilib did not load. Reload the page.');
}

export { Contract, Provider, Serializer, Signer, Transaction, utils };
