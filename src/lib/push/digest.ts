import { creditCardDebtSummary } from "@/lib/credit-card";
import { formatMoney } from "@/lib/format";
import { dueStockBuyReminders, findVooHoldings } from "@/lib/stock-reminders";
import { US_VOO_SCHEDULE, vooScheduleDay } from "@/lib/taiwan-business-day";
import type { Account, Book, Holding, StockTrade, Transaction } from "@/lib/types";
import { monthlyUsBuyDate } from "@/lib/us-market-day";

function addDays(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function md(iso: string) {
  return `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
}

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** VOO buy day this month or next, whichever is still ahead (or today). */
function nextVooDate(today: string) {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const thisMonth = monthlyUsBuyDate(year, month, vooScheduleDay(year, month));
  if (thisMonth >= today) return thisMonth;
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return monthlyUsBuyDate(next.y, next.m, vooScheduleDay(next.y, next.m));
}

/**
 * Morning push lines for things to act on today. Empty → no notification.
 * Pure: the cron loads rows with the service role and passes them in.
 */
export function morningDigestLines(input: {
  today: string;
  books: readonly Pick<Book, "id" | "name" | "deleted_at">[];
  holdings: readonly Holding[];
  trades: readonly StockTrade[];
  accounts: readonly Account[];
  cardTransactions: readonly Transaction[];
  /** Which topics the user wants; all on when omitted. */
  options?: { stocks: boolean; voo: boolean; cards: boolean };
}): string[] {
  const { today, books, holdings, trades, accounts, cardTransactions } = input;
  const options = input.options ?? { stocks: true, voo: true, cards: true };
  const lines: string[] = [];
  const liveBooks = books.filter((book) => !book.deleted_at);

  for (const book of liveBooks) {
    const bookHoldings = holdings.filter((h) => h.book_id === book.id && !h.deleted_at);
    const bookTrades = trades.filter((t) => t.book_id === book.id && !t.deleted_at);

    // 0050 buy day / VOO not recorded yet this month.
    for (const reminder of dueStockBuyReminders({ holdings: bookHoldings, trades: bookTrades, today })) {
      if (reminder.kind === "tw-stock" ? options.stocks : options.voo) lines.push(reminder.title);
    }

    // The day before a VOO buy: make sure the money is in the bank for the 圈存.
    if (options.voo && findVooHoldings(bookHoldings).length > 0 && nextVooDate(today) === addDays(today, 1)) {
      lines.push(`明天 VOO 定期定額，國泰活存先留約 ${formatMoney(US_VOO_SCHEDULE.reserveTwd, "TWD")}`);
    }

    // A US 圈存 past its deduction date still waits for the real amount.
    const usIds = new Set(bookHoldings.filter((h) => h.kind === "stock" && h.market === "US").map((h) => h.id));
    const unconfirmed = bookTrades.filter(
      (t) => usIds.has(t.holding_id) && t.action !== "dividend" && t.settlement_status === "pending" &&
        (t.settlement_date ?? t.trade_date) <= today,
    );
    if (options.voo && unconfirmed.length > 0) {
      lines.push("美股已到扣款日：看存摺金額，按「確認實扣」");
    }

    // Credit cards: bill closed yesterday, or due in 2 days / today.
    const bookAccounts = accounts.filter((a) => a.book_id === book.id && !a.deleted_at && a.type === "credit");
    if (options.cards && bookAccounts.length > 0) {
      const ids = new Set(bookAccounts.map((a) => a.id));
      const rows = cardTransactions.filter(
        (t) => t.book_id === book.id && (ids.has(t.account_id) || (t.transfer_account_id != null && ids.has(t.transfer_account_id))),
      );
      const summary = creditCardDebtSummary(bookAccounts, rows, today);
      const unpaid = summary.totalUnpaidDebt;
      if (summary.statementDate && summary.dueDate && unpaid > 0) {
        const daysToDue = daysBetween(today, summary.dueDate);
        if (today === addDays(summary.statementDate, 1)) {
          lines.push(`卡費帳單已出：待繳 ${formatMoney(unpaid, "TWD")}（${md(summary.dueDate)} 截止），和銀行帳單核對一下`);
        } else if (daysToDue === 2 || daysToDue === 0) {
          lines.push(`卡費 ${md(summary.dueDate)} ${daysToDue === 0 ? "今天" : "後天"}截止，待繳 ${formatMoney(unpaid, "TWD")}`);
        }
      }
    }
  }
  return [...new Set(lines)];
}
