// Safety card for tokens that are not on the official A Few Pools list (idea #29), and the copycat / scam block.
// Pure function, no network: the swap box passes what it already knows (lists, pools it found).
// Browser: window.AFPSafety. Node (tests): module.exports.
(function (root) {
  const THIN_USD = 100;    // deepest pool below this: a few dollars can move the price a lot
  const THIN_KOIN = 10000; // the same when only the size in KOIN is known (about $100 at $0.01)
  const usd = x => (x >= 1000 ? '$' + Math.round(x).toLocaleString('en-US') : '$' + (x >= 1 ? x.toFixed(0) : x.toFixed(2)));
  // Known scam or honeypot token addresses on Koinos: never offered, never routed, never swapped (pay, get or middle).
  // Add an address here with a short reason, in a pull request Carl merges. Empty until one is confirmed.
  const BLOCKED = Object.freeze({});
  // Token code we have checked: the exact code (sha256 of the uploaded wasm, as the chain reports it) that UP (official)
  // and 17 other KoinDX-listed tokens run, very likely KoinCity's launch template. Its transfer is UP's transfer, so it
  // has no hidden "can't sell" rule. An unlisted token running exactly this code may be a middle step of a route; its
  // creator can still mint or replace the code, so the swap box re-reads the code right before every swap.
  // Checked 2026-12-04 (project files token-vetting/unlisted-check-2026-12-04.md). Carl chose site routing only.
  const KNOWN_CODE = Object.freeze(['ad3776a10baeca82b244292daef4217fc09071e1faa920838f1d979c9ea223dc']);
  // the chain's hash: hex, optionally 0x and the multihash prefix 1220 (sha2-256, 32 bytes)
  const codeHex = h => String(h || '').toLowerCase().replace(/^0x/, '').replace(/^1220(?=[0-9a-f]{64}$)/, '');
  const knownCode = h => { const x = codeHex(h); return /^[0-9a-f]{64}$/.test(x) && KNOWN_CODE.includes(x); };
  // a symbol as people read it: case, spaces, dots and dashes ignored, and the look-alikes 0/O and 1/l/I made the same
  // Cyrillic and Greek capitals and small letters that look like Latin ones ("КОIN" with a Cyrillic К and О) are read as
  // the Latin letter first, and full-width letters are folded by NFKC, so those copies are caught too
  const CONF = { 'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'ѕ': 's',
    // AB-127: Greek and Cyrillic letters are read by how they LOOK, not by their name: small ν looks like v, υ and μ like
    // u, η like n, ς (also what NFKD makes of the lunate ϲ) like c; the capitals (read before lower-casing) keep their own look (Ν = N, Υ = Y, Μ = M, Η = H).
    // Cyrillic izhitsa Ѵ/ѵ looks like V/v.
    'α': 'a', 'β': 'b', 'ε': 'e', 'ζ': 'z', 'η': 'n', 'ι': 'i', 'κ': 'k', 'μ': 'u', 'ν': 'v', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x', 'ı': 'i', 'ς': 'c', 'ϳ': 'j',
    'Α': 'a', 'Β': 'b', 'Ε': 'e', 'Ζ': 'z', 'Η': 'h', 'Ι': 'i', 'Κ': 'k', 'Μ': 'm', 'Ν': 'n', 'Ο': 'o', 'Ρ': 'p', 'Τ': 't', 'Υ': 'y', 'Χ': 'x',
    'Ѵ': 'v', 'ѵ': 'v',
    // AB-215: the other Cyrillic letters that look like a Latin one: shha (h), komi de (d), qa (q), we and omega (w),
    // palochka (l, read as i like every l here), straight u (y), es with descender (c), en with tail and hook (h),
    // ghe with stroke (f), komi sje (g), soft sign (b), ukrainian ie (e), tshe and dje (h), ka with tails (k), dzhe (u),
    // capital I (И, a mirrored N; small и looks like u)
    'Є': 'e', 'є': 'e', 'Ћ': 'h', 'ћ': 'h', 'Ђ': 'h', 'ђ': 'h', 'Қ': 'k', 'қ': 'k', 'Ҡ': 'k', 'ҡ': 'k', 'Ӄ': 'k', 'ӄ': 'k', 'Џ': 'u', 'џ': 'u', 'И': 'n', 'и': 'u',
    'һ': 'h', 'Һ': 'h', 'ԁ': 'd', 'Ԁ': 'd', 'ԛ': 'q', 'Ԛ': 'q', 'ԝ': 'w', 'Ԝ': 'w', 'ѡ': 'w', 'Ѡ': 'w', 'ӏ': 'l', 'Ӏ': 'l', 'ү': 'y', 'Ү': 'y',
    'ұ': 'y', 'Ұ': 'y', 'ҫ': 'c', 'Ҫ': 'c', 'ӊ': 'h', 'Ӊ': 'h', 'ң': 'h', 'Ң': 'h', 'ӈ': 'h', 'Ӈ': 'h', 'Ғ': 'f', 'ғ': 'f', 'Ԍ': 'g', 'ԍ': 'g',
    'ь': 'b', 'Ь': 'b',
    // AB-059: Latin small capitals, Cherokee capitals (read before lower-casing) and Armenian letters that look Latin
    'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e', 'ꜰ': 'f', 'ɢ': 'g', 'ʜ': 'h', 'ɪ': 'i', 'ᴊ': 'j', 'ᴋ': 'k', 'ʟ': 'l', 'ᴍ': 'm', 'ɴ': 'n', 'ᴏ': 'o', 'ᴘ': 'p', 'ʀ': 'r', 'ꜱ': 's', 'ᴛ': 't', 'ᴜ': 'u', 'ᴠ': 'v', 'ᴡ': 'w', 'ʏ': 'y', 'ᴢ': 'z',
    'Ꭺ': 'a', 'Ᏼ': 'b', 'Ꮯ': 'c', 'Ꭰ': 'd', 'Ꭼ': 'e', 'Ꮐ': 'g', 'Ꮋ': 'h', 'Ꭵ': 'i', 'Ꭻ': 'j', 'Ꮶ': 'k', 'Ꮮ': 'l', 'Ꮇ': 'm', 'Ꮲ': 'p', 'Ꮪ': 's', 'Ꭲ': 't', 'Ꮩ': 'v', 'Ꮃ': 'w', 'Ꮓ': 'z', 'Ꭴ': 'u', 'Ꮢ': 'r',
    'օ': 'o', 'Օ': 'o', 'ս': 'u', 'Ս': 'u', 'ո': 'n', 'հ': 'h', 'ց': 'g', 'զ': 'q', 'Լ': 'l',
    'Ⴝ': 's', // Georgian
    // Cherokee small letters (what the capitals above become after lower-casing)
    'ꭺ': 'a', 'ᏼ': 'b', 'ꮯ': 'c', 'ꭰ': 'd', 'ꭼ': 'e', 'ꮐ': 'g', 'ꮋ': 'h', 'ꭵ': 'i', 'ꭻ': 'j', 'ꮶ': 'k', 'ꮮ': 'l', 'ꮇ': 'm', 'ꮲ': 'p', 'ꮪ': 's', 'ꭲ': 't', 'ꮩ': 'v', 'ꮃ': 'w', 'ꮓ': 'z', 'ꭴ': 'u', 'ꮢ': 'r',
    // AB-086: Lisu (a whole alphabet of Latin capitals) and Coptic, the same table Koinos Tools' token list uses
    'ꓐ': 'b', 'ꓑ': 'p', 'ꓓ': 'd', 'ꓔ': 't', 'ꓖ': 'g', 'ꓗ': 'k', 'ꓙ': 'j', 'ꓚ': 'c', 'ꓜ': 'z', 'ꓝ': 'f', 'ꓟ': 'm', 'ꓠ': 'n', 'ꓡ': 'l',
    'ꓢ': 's', 'ꓣ': 'r', 'ꓦ': 'v', 'ꓧ': 'h', 'ꓪ': 'w', 'ꓫ': 'x', 'ꓬ': 'y', 'ꓮ': 'a', 'ꓰ': 'e', 'ꓲ': 'i', 'ꓳ': 'o', 'ꓴ': 'u',
    'ⲁ': 'a', 'ⲃ': 'b', 'ⲉ': 'e', 'ⲅ': 'r', 'ⲏ': 'h', 'ⲓ': 'i', 'ⲕ': 'k', 'ⲙ': 'm', 'ⲛ': 'n', 'ⲟ': 'o', 'ⲣ': 'p', 'ⲥ': 'c', 'ⲧ': 't', 'ⲩ': 'y', 'ⲭ': 'x' };
  // NFKD + dropping accent marks: 'ỌỊ' reads as 'OI' (not stripped to nothing)
  // combining Latin small letters (U+0363..U+036F) sit on top of a letter and read as that letter ("KͦIN" = "KoIN"):
  // turned into the letter itself before accent marks are dropped
  const COMB = 'aeiouc' + 'dhmrtvx';
  // small letters whose capital looks different (г like r but Г not, п like n but П not): read only when written small
  const SMALL = { 'г': 'r', 'п': 'n' };
  const fold = s => String(s || '').replace(/[\u0363-\u036F]/g, c => COMB[c.charCodeAt(0) - 0x363]).normalize('NFKD').replace(/\p{M}/gu, '').replace(/./gu, c => CONF[c] || SMALL[c] || c).toLowerCase().replace(/./gu, c => CONF[c] || c);
  // digits people read as a letter: 0/O and 1/l/I, and (red team 12-22) 5/S and 3/E as Koinos Tools' token list does,
  // plus 8/B, 7/T, 4/A and 6/G. Both sides of a comparison are read this way, so a real token's own digits still match.
  const DIGIT = { 0: 'o', 1: 'i', l: 'i', 5: 's', 3: 'e', 8: 'b', 7: 't', 4: 'a', 6: 'g' };
  const digits = s => s.replace(/[01l538746]/g, c => DIGIT[c]);
  // characters nobody can see (Hangul fillers, blank Braille, zero-width and direction marks, ...). An emoji's variation
  // selector, joiner and flag tags, and the non-joiner that Persian words need, are left out: honest names use them.
  // A copy using one of those is still caught, because look() drops them before comparing.
  const UNSEEN = /(?![\u200C\u200D\uFE00-\uFE0F\u{E0020}-\u{E007F}])[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u2800]/u;
  const look = s => digits(fold(s).replace(/[^a-z0-9]/g, ''));
  // AB-086: look() drops what the table does not know, so "K?IN" with a look-alike missing from the table (another
  // alphabet, a circle "○", a bar "|") read "kin" and passed. lookQ keeps every visible character the table does not
  // know as '?' (only spaces, invisible format characters and the separators . - _ are dropped; | and ! read as i),
  // and a '?' may stand for any one letter when compared with a trusted symbol, as Koinos Tools' token list does.
  const lookQ = s => digits(fold(s).replace(/[|!]/g, 'i').replace(/[^a-z0-9]/gu, c => (/[\s\p{Cf}._\-]/u.test(c) || UNSEEN.test(c) ? '' : '?')));
  const unknownLetters = s => [...fold(s)].filter(c => !/[a-z0-9]/.test(c) && /[\p{L}\p{N}]/u.test(c));
  // The wildcard rule must not take a word written in another language for a copy ("ДОГ" reads "?o?"). It applies when
  // the symbol mixes writing systems (Latin with anything, or two others), or when an unknown character is a symbol
  // or comes from an alphabet whose letters are mostly Latin look-alikes (Lisu, Cherokee, Canadian syllabics, ...).
  const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Armenian', 'Georgian', 'Han', 'Hiragana', 'Katakana', 'Hangul', 'Arabic', 'Hebrew', 'Thai', 'Devanagari', 'Bengali', 'Tamil', 'Ethiopic']
    .map(n => [n, new RegExp(`\\p{Script=${n}}`, 'u')]);
  const LOOKALIKE = /[\p{Script=Lisu}\p{Script=Cherokee}\p{Script=Canadian_Aboriginal}\p{Script=Runic}\p{Script=Tifinagh}\p{Script=Coptic}\p{Script=Old_Italic}\p{Script=Deseret}\p{Script=Gothic}\p{Script=Osage}\p{Script=Vai}\p{Script=Bamum}\p{Script=Nko}\p{Script=Old_Permic}\p{Script=Carian}\p{Script=Lycian}\p{Script=Glagolitic}\p{Script=Ogham}\p{Script=Warang_Citi}\p{Script=Mende_Kikakui}]/u;
  const scriptOf = c => { for (const [n, r] of SCRIPTS) if (r.test(c)) return n; return 'other:' + c; };
  // (wildOk reads the symbol with NFKC, fold with NFKD on purpose: a mark NFKC leaves on its own counts as a symbol
  // here, which only widens the wildcard)
  function wildOk(sym) {
    if ([...fold(sym)].some(c => !/[a-z]/.test(c) && /\p{Script=Latin}/u.test(c))) return true; // Ƙ, Ɵ, Ɨ, Ħ: Latin letters the table doesn't map
    const chars = [...String(sym || '').normalize('NFKC')].filter(c => !/[\s\p{Cf}._\-]/u.test(c));
    const letters = chars.filter(c => /[\p{L}\p{N}]/u.test(c) && !/[0-9]/.test(c));
    if (new Set(letters.map(scriptOf)).size >= 2) return true;
    // AB-215: a symbol all in Cyrillic or Greek that reads as Latin letters for the most part ("ѴЕТ" + one letter the
    // table does not know) is a copy with a gap, not a word. At least 3 letters must read as Latin, so short words
    // ("ДОГ", "ДНР", "ГДЕ") stay words
    if (letters.length && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(letters[0])) {
      const read = [...fold(sym)].filter(c => /[\p{L}\p{N}]/u.test(c)), known = read.filter(c => /[a-z0-9]/.test(c)).length;
      if (known >= 3 && known > read.length - known) return true;
    }
    return chars.some(c => !/[\p{L}\p{N}]/u.test(c) || LOOKALIKE.test(c));
  }
  function sameLook(q, k) {
    return q.includes('?') && q.length === k.length && [...q].every((c, i) => c === '?' || c === k[i]);
  }
  // the trusted token whose symbol this one copies, or null (used by the swap box block and the holders page warning)
  function copyOf(sym, id, trusted) {
    const k = look(sym), q = lookQ(sym), wild = q.includes('?') && wildOk(sym);
    if (!k && !q) return null;
    return (trusted || []).find(x => x && String(x.id) !== String(id || '') && ((k && look(x.sym) === k) || (q && q === look(x.sym)) || (wild && sameLook(q, look(x.sym))))) || null;
  }
  // Why a token must never be traded, or null. t = {sym, id, official, listed}; trusted = [{sym, id}] the official
  // tokens and KoinDX's token list. A token on neither list that reads like a trusted token's symbol (a fake "KOIN",
  // "vUSDT", "V H P") is a copycat: real projects don't reuse another token's name, scams do.
  function blockReason(t, trusted) {
    if (!t) return null;
    const id = String(t.id || '');
    if (Object.prototype.hasOwnProperty.call(BLOCKED, id)) return `Blocked: ${BLOCKED[id]}`;
    if (t.official || t.listed) return null;
    const real = copyOf(t.sym, id, trusted);
    if (real) return `Blocked: this is not the real ${String(real.sym)}. It copies the name of a listed token (the real one is ${String(real.id)}).`;
    return UNSEEN.test(String(t.sym || '')) ? 'Blocked: its symbol has characters in it that nobody can see. Honest tokens have no reason to do that.' : null;
  }
  // t = {sym, id, official, listed, blocked}; pools = [{usd}] pools that hold this token. Returns null for official tokens.
  function card(t, pools) {
    if (t && t.blocked) return { sym: String(t.sym || ''), id: String(t.id || ''), level: 'blocked', lines: [{ bad: true, text: String(t.blocked) }, { bad: true, text: 'A Few Pools will not swap it, route through it or sell it.' }] };
    if (!t || t.official) return null;
    const depths = (pools || []).map(p => +p.usd || 0).filter(x => x > 0).sort((a, b) => b - a);
    const deepest = depths[0] || 0;
    // no pool has a dollar figure (KoinDX's server down and no trustworthy KOIN price): its size in KOIN is shown instead
    const inKoin = depths.length ? [] : (pools || []).map(p => +p.koin || 0).filter(x => x > 0).sort((a, b) => b - a);
    const thin = inKoin.length ? inKoin[0] < THIN_KOIN : deepest < THIN_USD;
    const lines = [];
    lines.push({ bad: true, text: 'Not on the official A Few Pools token list (Tokens page).' });
    lines.push(t.listed ? { bad: false, text: "On KoinDX's token list." } : { bad: true, text: "Not on KoinDX's token list either. Anyone can make a token with any name, and its own code runs during your swap." });
    if (!t.listed && t.sameCode) lines.push({ bad: false, text: 'Runs exactly the same token code as UP (checked on chain), so selling works the same way. Its maker can still create more of it.' });
    lines.push(depths.length
      ? { bad: deepest < THIN_USD, text: `${depths.length} pool${depths.length > 1 ? 's' : ''}; the deepest holds about ${usd(deepest)}${deepest < THIN_USD ? ': very thin, small trades move the price a lot' : ''}.` }
      : inKoin.length ? { bad: thin, text: `${inKoin.length} pool${inKoin.length > 1 ? 's' : ''}; the deepest holds about ${Math.round(inKoin[0]).toLocaleString('en-US')} KOIN in all${thin ? ': very thin, small trades move the price a lot' : ''}.` }
      : { bad: true, text: 'No pool with more than a few dollars in it (or none with a known value).' });
    const level = !t.listed && thin ? 'danger' : 'caution';
    return { sym: String(t.sym || ''), id: String(t.id || ''), level, lines };
  }
  const api = { card, blockReason, copyOf, look, lookQ, unknownLetters, BLOCKED, THIN_USD, KNOWN_CODE, knownCode, codeHex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AFPSafety = api;
})(typeof window !== 'undefined' ? window : globalThis);
