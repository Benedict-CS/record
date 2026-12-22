import { isComposingText, normalizeSearchQuery, parseAmountRange } from "./search-query";

function eq(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: ${JSON.stringify(actual)}`);
  }
}

eq(normalizeSearchQuery(" $1,200 "), "1200", "money formatting is ignored");
eq(normalizeSearchQuery("NT$35,000"), "35000", "NT$ prefix");
eq(normalizeSearchQuery("５００"), "500", "full-width digits");
eq(normalizeSearchQuery("2026/9/5"), "2026-09-05", "slashed date");
eq(normalizeSearchQuery("2026-09"), "2026-09", "stored month form is unchanged");
eq(normalizeSearchQuery("2026年9月"), "2026-09", "Chinese month");
eq(normalizeSearchQuery("2026年9月5日"), "2026-09-05", "Chinese date");
eq(normalizeSearchQuery("7-11"), "7-11", "shop names are not dates");
eq(normalizeSearchQuery("7/11"), "7/11", "short dates stay text");
eq(normalizeSearchQuery("午餐 便當"), "午餐 便當", "words are kept");
eq(isComposingText("ㄨㄨˇ"), true, "bopomofo in progress");
eq(isComposingText("咖啡ㄊ"), true, "bopomofo after a word");
eq(isComposingText("咖啡 cafe 500"), false, "finished text");
eq(parseAmountRange("500", "100"), { min: 100, max: 500 }, "reversed range is swapped");
eq(parseAmountRange("", "100"), { min: null, max: 100 }, "open range");
eq(parseAmountRange("0", ""), { min: 0, max: null }, "zero counts");

console.log("search-query tests ok");
