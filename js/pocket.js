// Pocket Signer bridge (loaded as <script type="module">). The site's other scripts are plain scripts, so this hands
// the pinned Koinos Tools client (vendor/pocket-link-*.js, MIT, hash-pinned in vendor/SHA256SUMS) to them as
// window.AFPPocket. Pocket Signer runs in its own tab at https://pocket-signer.pages.dev/: the key is opened there and
// never comes to this site. This site gets only the address the person shares and transactions they signed there.
// Module scripts run before DOMContentLoaded, so js/pools.js sees window.AFPPocket when it wires its buttons.
import { openPocket, pocketAccounts, pocketSigner, pocketOpen, POCKET_ORIGIN } from '../vendor/pocket-link-kt-bc659c5.js';

window.AFPPocket = Object.freeze({ openPocket, pocketAccounts, pocketSigner, pocketOpen, origin: POCKET_ORIGIN });
