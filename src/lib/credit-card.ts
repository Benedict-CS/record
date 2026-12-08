import { isBorrowedPending } from "./borrowed";
import { roundMoney } from "./calculator";
import type { Account, AccountBalance, Transaction } from "./types";

type CreditAccountLike = Pick<
  Account,
  "id" | "type" | "opening_balance" | "deleted_at"
>;

type CreditTxLike = Pick<
  Transaction,
  | "type"
  | "amount"
  | "account_id"
  | "transfer_account_id"
  | "deleted_at"
  | "borrowed_from"
  | "borrowed_settled"
>;

export interface CreditCardAccountDebt<
  TAccount extends CreditAccountLike = Account,
> {
  account: TAccount;
  balance: number;
  unpaidDebt: number;
}

export interface CreditCardDebtSummary<
  TAccount extends CreditAccountLike = Account,
> {
  totalUnpaidDebt: number;
  accounts: CreditCardAccountDebt<TAccount>[];
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function creditCardDebtSummaryFromBalances<
  TAccount extends CreditAccountLike = Account,
>(
  balances: readonly { account: TAccount; balance: number }[],
): CreditCardDebtSummary<TAccount> {
  const accounts = balances
    .filter((item) => !item.account.deleted_at && item.account.type === "credit")
    .map((item) => {
      const balance = normalizeZero(roundMoney(item.balance));
      const unpaidDebt = normalizeZero(Math.max(0, roundMoney(-balance)));
      return {
        account: item.account,
        balance,
        unpaidDebt,
      };
    });
  const totalUnpaidDebt = normalizeZero(
    roundMoney(accounts.reduce((sum, item) => sum + item.unpaidDebt, 0)),
  );
  return {
    totalUnpaidDebt,
    accounts,
  };
}

/**
 * Compute per-credit-account balances and unpaid debt on live rows.
 * Balance follows exact signed math:
 * opening_balance + income + transfer_in - expense - hold - transfer_out.
 */
export function creditCardDebtSummary<
  TAccount extends CreditAccountLike = Account,
>(
  accounts: readonly TAccount[],
  transactions: readonly CreditTxLike[],
): CreditCardDebtSummary<TAccount> {
  const deltas = new Map<string, number>();
  const add = (accountId: string | null | undefined, amount: number) => {
    if (!accountId) return;
    deltas.set(accountId, roundMoney((deltas.get(accountId) ?? 0) + amount));
  };

  for (const tx of transactions) {
    if (tx.deleted_at) continue;
    if (isBorrowedPending(tx)) continue;
    if (tx.type === "income") {
      add(tx.account_id, tx.amount);
    } else if (tx.type === "expense" || tx.type === "hold") {
      add(tx.account_id, -tx.amount);
    } else if (tx.type === "transfer") {
      add(tx.account_id, -tx.amount);
      add(tx.transfer_account_id, tx.amount);
    }
  }

  const balances: { account: TAccount; balance: number }[] = accounts
    .filter((account) => !account.deleted_at && account.type === "credit")
    .map((account) => ({
      account,
      balance: roundMoney(
        (account.opening_balance ?? 0) + (deltas.get(account.id) ?? 0),
      ),
    }));

  return creditCardDebtSummaryFromBalances(balances);
}

/**
 * Compute the account opening_balance needed so a credit card's live
 * unpaidDebt equals `targetDebt` without touching any bank holdings or
 * creating fake expense rows.
 */
export function openingBalanceForTargetDebt(
  creditAccountId: string,
  targetDebt: number,
  transactions: readonly CreditTxLike[],
): number {
  const safeDebt = Math.max(0, roundMoney(targetDebt));
  let txDelta = 0;
  for (const tx of transactions) {
    if (tx.deleted_at) continue;
    if (isBorrowedPending(tx)) continue;
    if (tx.type === "income" && tx.account_id === creditAccountId) {
      txDelta = roundMoney(txDelta + tx.amount);
    } else if (
      (tx.type === "expense" || tx.type === "hold") &&
      tx.account_id === creditAccountId
    ) {
      txDelta = roundMoney(txDelta - tx.amount);
    } else if (tx.type === "transfer") {
      if (tx.account_id === creditAccountId) {
        txDelta = roundMoney(txDelta - tx.amount);
      }
      if (tx.transfer_account_id === creditAccountId) {
        txDelta = roundMoney(txDelta + tx.amount);
      }
    }
  }
  return normalizeZero(roundMoney(-safeDebt - txDelta));
}

export function isCreditCardPayment(
  tx: Pick<Transaction, "type" | "transfer_account_id">,
  accounts: readonly Pick<Account, "id" | "type">[],
): boolean {
  if (tx.type !== "transfer" || !tx.transfer_account_id) return false;
  return accounts.some(
    (account) =>
      account.id === tx.transfer_account_id && account.type === "credit",
  );
}

export type CreditCardBalanceRow = AccountBalance;
