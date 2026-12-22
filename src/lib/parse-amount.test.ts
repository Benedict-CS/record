import { parseAmountText } from "./parse-amount";

function same(text: string, expected: number) {
  const actual = parseAmountText(text);
  if (!Object.is(actual, expected)) {
    throw new Error(`${JSON.stringify(text)}: expected ${expected}, got ${actual}`);
  }
}

same("12000", 12000);
same("12,000", 12000);
same("NT$ 12,000", 12000);
same("RM 1,234.50", 1234.5);
same("１２，０００", 12000);
same("0", 0);
same("-5", -5);
same("", NaN);
same("  ", NaN);
same("abc", NaN);
same("12元", NaN);

console.log("parse-amount tests passed");
