/** Bopomofo letters and tone marks: text still being composed with 注音. */
const BOPOMOFO = /[\u3105-\u312F\u31A0-\u31BF\u02C7\u02CA\u02CB\u02D9]/;

/** True while the box holds half-typed 注音, which can never match a record. */
export function isComposingText(value: string): boolean {
  return BOPOMOFO.test(value);
}

/**
 * Amounts and dates are stored as plain "1200" and "2026-09-05". Accept the
 * way people type them ("$1,200", "１２００", "2026/9/5"); other text is kept.
 */
export function normalizeSearchQuery(value: string): string {
  const text = value.trim();
  const ascii = text.normalize("NFKC").replace(/\s+/g, "");
  if (/^(NT)?\$?\d{1,3}(,\d{3})+(\.\d+)?$/i.test(ascii) || /^(NT)?\$?\d+(\.\d+)?$/i.test(ascii)) {
    return ascii.replace(/^(NT)?\$?/i, "").replace(/,/g, "");
  }
  const date = ascii.match(/^(\d{4})[-/.年](\d{1,2})(?:月|[-/.](\d{1,2})|月(\d{1,2})日?)?$/);
  if (date) {
    const day = date[3] ?? date[4];
    const month = date[2].padStart(2, "0");
    return day ? `${date[1]}-${month}-${day.padStart(2, "0")}` : `${date[1]}-${month}`;
  }
  return text;
}

/** Parse the two amount boxes; a reversed range is swapped like the dates are. */
export function parseAmountRange(
  minText: string,
  maxText: string,
): { min: number | null; max: number | null } {
  const read = (text: string) => {
    if (!text.trim()) return null;
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  };
  const min = read(minText);
  const max = read(maxText);
  return min !== null && max !== null && min > max
    ? { min: max, max: min }
    : { min, max };
}
