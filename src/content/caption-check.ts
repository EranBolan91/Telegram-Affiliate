/** Compares an AI caption with its source, so a wrong price or coupon is never posted. */

const CURRENCY: [string, string][] = [
  ['\\$', '$'],
  ['₪', '₪'],
  ['ש"ח', '₪'],
  ['ש״ח', '₪'],
  ['שקלים', '₪'],
  ['שקל', '₪'],
  ['דולרים', '$'],
  ['דולר', '$'],
  ['€', '€'],
  ['£', '£'],
  ['%', '%'],
];
const NUM = String.raw`\d+(?:[.,]\d+)*`;
const SIGN = CURRENCY.map(([pattern]) => pattern).join('|');
const AMOUNT_RE = new RegExp(`(${NUM})\\s*(${SIGN})|(${SIGN})\\s*(${NUM})`, 'g');
const LINK_RE = /https?:|www\.|t\.me\/|(?:^|\s)@\w/i;

/** 1,299.00 -> 1299; 59.90 -> 59.9 */
function normalizeNumber(raw: string): string {
  const plain = raw.replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$/.test(plain) ? String(Number(plain)) : plain;
}

function numbers(text: string): Set<string> {
  return new Set((text.match(new RegExp(NUM, 'g')) ?? []).map(normalizeNumber));
}

/** Prices and percentages with their unit, such as "$9.99", "₪33" or "%50". */
function amounts(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(AMOUNT_RE)) {
    const sign = m[2] ?? m[3];
    const unit = CURRENCY.find(([pattern]) => pattern.replace('\\', '') === sign)![1];
    out.add(unit + normalizeNumber(m[1] ?? m[4]));
  }
  return out;
}

/** Percentages presented as a discount, unlike "60% cotton". */
function discounts(text: string): Set<string> {
  const word = '(?:הנחה|הנחת|discount|off)';
  const re = new RegExp(`(${NUM})\\s*%\\s*${word}|${word}[^\\d\\n]{0,15}(${NUM})\\s*%`, 'gi');
  return new Set([...text.matchAll(re)].map((m) => normalizeNumber(m[1] ?? m[2])));
}

/** Coupon codes: Latin words following "coupon"/"code" on the same line. */
function coupons(text: string): Set<string> {
  const out = new Set<string>();
  for (const line of text.split('\n')) {
    const at = line.search(/קופון|קוד|coupon|code/i);
    if (at < 0) continue;
    for (const code of line.slice(at).match(/\b[A-Z0-9]{5,}\b/g) ?? []) if (/[A-Z]/.test(code)) out.add(code);
  }
  return out;
}

/** Returns what is wrong with the caption, or null when it is safe to post. */
export function captionProblem(source: string, caption: string): string | null {
  if (!caption.trim()) return 'empty';
  if (LINK_RE.test(caption)) return 'contains a link';
  // Small models sometimes slip into another script in the middle of a sentence.
  const foreign = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]/u;
  if (/\p{Script=Hebrew}/u.test(source) && /\p{Script=Hebrew}/u.test(caption) && !foreign.test(source) && foreign.test(caption)) {
    return 'mixes in another language';
  }
  for (const code of coupons(source)) if (!caption.includes(code)) return `missing coupon ${code}`;

  const sourceAmounts = amounts(source);
  const captionAmounts = amounts(caption);
  for (const a of captionAmounts) if (!sourceAmounts.has(a)) return `amount not in the source: ${a}`;
  for (const a of sourceAmounts) if (!a.startsWith('%') && !captionAmounts.has(a)) return `missing price ${a}`;

  const sourceDiscounts = discounts(source);
  for (const d of discounts(caption)) if (!sourceDiscounts.has(d)) return `discount not in the source: ${d}%`;

  const sourceNumbers = numbers(source);
  for (const n of numbers(caption)) if (!sourceNumbers.has(n)) return `number not in the source: ${n}`;
  return null;
}
