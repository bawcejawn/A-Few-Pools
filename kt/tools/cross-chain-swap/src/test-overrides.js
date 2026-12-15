// Copied from Koinos Tools (github.com/bawcejawn/Koinos-Tools, MIT licence, see kt/LICENSE) at commit f7ec548f461f8194d398a3f3feaba28d9e913ef9 (kt/SOURCE) by scripts/kt-sync.mjs. A Few Pools changes are marked "A Few Pools change".
// Test-only key (audit AB-120). chains.js honours the `swaps` and `deployments` options (turn the mainnet switch on,
// list other contracts) ONLY when they come with { testOnly: TEST_ONLY } from this file. No page may import this
// file: tests/test-overrides-guard.test.js fails if anything under site/, a tool's src/ or app/ (other than chains.js)
// does. Without it, the switch and the listed contracts are always the ones written in chains.js.
export const TEST_ONLY = Object.freeze({ testOnly: 'tests only, never a page' });
