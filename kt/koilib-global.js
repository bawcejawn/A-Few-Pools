// Copied from Koinos Tools (github.com/bawcejawn/Koinos-Tools, MIT licence, see kt/LICENSE) at commit f7ec548f461f8194d398a3f3feaba28d9e913ef9 (kt/SOURCE) by scripts/kt-sync.mjs. A Few Pools changes are marked "A Few Pools change".
// Lets browser modules write `import { Contract } from 'koilib'`, the same as in Node.
// The page loads koilib's own browser bundle (lib/koilib/koinos.min.js, built by
// scripts/build-site.js from the pinned npm package) first; it puts koilib on window.
// An import map in the page points the name 'koilib' at this file.

const { Contract, Provider, Serializer, Signer, Transaction, utils } = globalThis;
if (!Contract || !Provider || !Serializer || !Transaction || !utils) {
  throw new Error('koilib did not load. Reload the page.');
}

export { Contract, Provider, Serializer, Signer, Transaction, utils };
