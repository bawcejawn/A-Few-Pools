// The swap rate of an offer, from its two amounts only (Carl, 2026-12-08: "show the conversion rate from the swap values
// being entered; no live pricing"). Both directions: "1 ETH = 3,000 USDC · 1 USDC = 0.000333333 ETH".
// For reading only: every review still shows the exact amounts. No network, no prices, no money logic.

const SIG = 6; // significant digits shown

// a / b (as numbers of whole tokens, given in smallest units with their decimals), to SIG significant digits
export function ratio(a, aDecimals, b, bDecimals) {
  const x = BigInt(a);
  const y = BigInt(b);
  if (x <= 0n || y <= 0n) return null;
  // value = (x / 10^aDec) / (y / 10^bDec) = x * 10^bDec / (y * 10^aDec); scaled by 10^36 for the digits
  const SCALE = 36;
  const q = (x * 10n ** BigInt(bDecimals) * 10n ** BigInt(SCALE)) / (y * 10n ** BigInt(aDecimals));
  if (q === 0n) return '< 0.000000000001';
  const digits = q.toString();
  const intLen = digits.length - SCALE; // digits before the point (may be <= 0)
  // keep SIG significant digits
  const keep = digits.slice(0, SIG).padEnd(SIG, '0');
  let whole;
  let frac;
  if (intLen > 0) {
    if (intLen >= SIG) return group(digits.slice(0, intLen));
    whole = keep.slice(0, intLen);
    frac = keep.slice(intLen);
  } else {
    whole = '0';
    frac = '0'.repeat(-intLen) + keep;
    if (-intLen > 12) return '< 0.000000000001';
  }
  frac = frac.replace(/0+$/, '');
  return frac ? `${group(whole)}.${frac}` : group(whole);
}

function group(intDigits) {
  return intDigits.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** "1 A = r B · 1 B = r' A" from amounts in smallest units, or '' when either side is missing. */
export function rateLine(give, giveDecimals, giveSym, get, getDecimals, getSym) {
  const fwd = ratio(get, getDecimals, give, giveDecimals);
  const back = ratio(give, giveDecimals, get, getDecimals);
  if (!fwd || !back) return '';
  const a = String(giveSym || 'token you give');
  const b = String(getSym || 'token you get');
  return `1 ${a} = ${fwd} ${b} · 1 ${b} = ${back} ${a}`;
}

/** The same from typed amounts ("1.5", "3,000"): '' when either is not a positive number. */
export function rateFromText(giveText, giveSym, getText, getSym) {
  const units = (t) => {
    const s = String(t ?? '').replace(/,/g, '').trim();
    if (!/^\d{1,30}(\.\d{1,30})?$/.test(s)) return null;
    const [w, f = ''] = s.split('.');
    return { v: BigInt(w + f), d: f.length };
  };
  const g = units(giveText);
  const w = units(getText);
  if (!g || !w || g.v <= 0n || w.v <= 0n) return '';
  return rateLine(g.v, g.d, giveSym, w.v, w.d, getSym);
}
