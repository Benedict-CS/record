/**
 * Reads an amount typed or pasted into a text field: "12,000", "NT$ 12000"
 * and full-width digits from a Chinese keyboard all mean 12000. Anything
 * else, including an empty field, is NaN.
 */
export function parseAmountText(text: string): number {
  const cleaned = text
    .normalize("NFKC")
    .replace(/^\s*(NT\$|RM|\$)/i, "")
    .replace(/[\s,]/g, "");
  return cleaned === "" ? NaN : Number(cleaned);
}
