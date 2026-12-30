"use client";

import { useState, type FormEvent } from "react";
import { FormSheet } from "@/components/FormSheet";
import { useBook } from "@/components/BookProvider";
import { COMPOUNDING_OPTIONS, HOLDING_KINDS } from "@/lib/holding-kinds";
import { formatMoney, todayLocal } from "@/lib/format";
import { monthlyInterest, yearlyInterest } from "@/lib/interest";
import { parseAmountText } from "@/lib/parse-amount";
import type { Holding, HoldingKind, InterestCompounding } from "@/lib/types";

export type HoldingFormValues = {
  name: string;
  kind: HoldingKind;
  institution: string;
  ticker: string | null;
  market: "TW" | "US";
  amount: number;
  annual_rate: number;
  compounding: InterestCompounding;
  start_date: string;
  maturity_date: string | null;
  note: string;
};

/** Accepts "1,234,567" and full-width digits; empty counts as 0. */
function parseNumber(input: string) {
  return input.trim() ? parseAmountText(input) : 0;
}

export function HoldingFormSheet({
  open,
  holding,
  onClose,
  onSubmit,
  onDelete,
}: {
  open: boolean;
  holding: Holding | null;
  onClose: () => void;
  onSubmit: (values: HoldingFormValues) => Promise<void>;
  /** Shown as a quiet button when editing, so stock holdings can be removed too. */
  onDelete?: (holding: Holding) => Promise<void> | void;
}) {
  const { book } = useBook();
  const currency = book?.currency ?? "TWD";
  // Caller remounts with a key on open, so these initials reset per open.
  const [name, setName] = useState(holding?.name ?? "");
  const [kind, setKind] = useState<HoldingKind>(holding?.kind ?? "savings");
  const [institution, setInstitution] = useState(holding?.institution ?? "");
  const [ticker, setTicker] = useState(holding?.ticker ?? "");
  const [market, setMarket] = useState<"TW" | "US">(holding?.market === "US" ? "US" : "TW");
  const [amount, setAmount] = useState(holding ? String(holding.amount) : "");
  const [rate, setRate] = useState(holding ? String(holding.annual_rate) : "");
  const [compounding, setCompounding] = useState<InterestCompounding>(
    holding?.compounding ?? "none",
  );
  const [startDate, setStartDate] = useState(
    holding?.start_date ?? todayLocal(),
  );
  const [maturity, setMaturity] = useState(holding?.maturity_date ?? "");
  const [note, setNote] = useState(holding?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const parsedAmount = parseNumber(amount);
  const parsedRate = parseNumber(rate);
  const previewCompounding =
    parsedRate > 0 && compounding === "none" ? "simple" : compounding;
  const previewMonthly =
    Number.isFinite(parsedAmount) && Number.isFinite(parsedRate)
      ? monthlyInterest(parsedAmount, parsedRate)
      : 0;
  const previewYearly =
    Number.isFinite(parsedAmount) && Number.isFinite(parsedRate)
      ? yearlyInterest(parsedAmount, parsedRate, previewCompounding)
      : 0;

  // A stock keeps its trades and a deposit its balance, so an existing holding
  // can move between bank kinds but never into or out of 股票.
  const kindOptions = holding
    ? HOLDING_KINDS.filter((item) => (item.id === "stock") === (holding.kind === "stock"))
    : HOLDING_KINDS;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("請輸入名稱");
      return;
    }
    if (kind === "stock" && !ticker.trim()) {
      setError(market === "US" ? "請輸入美股代號，例如 VOO" : "請輸入股票代號，例如 0050");
      return;
    }
    const nextAmount = kind === "stock" ? (holding?.amount ?? 0) : parsedAmount;
    const nextRate = parsedRate;
    if (!Number.isFinite(nextAmount) || nextAmount < 0) {
      setError("金額無效");
      return;
    }
    if (!Number.isFinite(nextRate) || nextRate < 0) {
      setError("年利率無效");
      return;
    }
    if (maturity.trim() && startDate && maturity < startDate) {
      setError("到期日不可早於起息日");
      return;
    }
    setSaving(true);
    try {
      await onSubmit({
        name: trimmed,
        kind,
        institution: institution.trim(),
        ticker: kind === "stock" ? ticker.trim().toUpperCase() || null : null,
        market: kind === "stock" ? market : "TW",
        amount: nextAmount,
        annual_rate: nextRate,
        compounding:
          nextRate > 0 && compounding === "none" ? "simple" : compounding,
        start_date: startDate,
        maturity_date: maturity.trim() ? maturity : null,
        note: note.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "儲存失敗");
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormSheet
      open={open}
      onClose={onClose}
      title={holding ? "編輯資產" : "新增存款／股票"}
    >
      <form onSubmit={submit} className="space-y-3">
        {kindOptions.length > 1 ? <div role="group" aria-label="種類">
          <span className="mb-1.5 block text-xs text-[var(--muted)]">種類</span>
          <div className="flex flex-wrap gap-1.5">
            {kindOptions.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={kind === item.id}
                onClick={() => setKind(item.id)}
                className={[
                  "min-h-11 rounded-xl px-3 text-xs transition active:scale-95",
                  kind === item.id
                    ? "border border-[#A7DCC7] bg-[#E9F5F0] font-semibold text-[#08785C]"
                    : "border border-[var(--line)] bg-[var(--paper)] text-[var(--muted)]",
                ].join(" ")}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div> : null}

        <label className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">名稱</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={kind === "stock" ? (market === "US" ? "例如：Vanguard S&P 500" : "例如：元大台灣50") : "例如：玉山定存、ShopeePay"}
            className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3 text-base outline-none focus:border-[var(--accent)]"
          />
        </label>

        {kind === "stock" ? (
          <fieldset className="space-y-1.5">
            <legend className="text-xs text-[var(--muted)]">市場</legend>
            <div className="grid grid-cols-2 gap-2">
              {([ ["TW", "台股 · TWD"], ["US", "美股 · USD"] ] as const).map(([value, label]) => (
                <button key={value} type="button" disabled={Boolean(holding)} aria-pressed={market === value} onClick={() => setMarket(value)} className={`min-h-11 rounded-xl px-3 text-xs transition disabled:opacity-70 ${market === value ? "border-2 border-[#1E293B]/70 bg-white font-bold text-[#1E293B] shadow-2xs" : "border border-[#E2E8F0] bg-white/80 font-medium text-[#556377] hover:text-[#1E293B]"}`}>
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}

        {kind === "stock" ? (
          <label className="block">
            <span className="mb-1 block text-xs text-[var(--muted)]">股票代號</span>
            <input
              value={ticker}
              onChange={(event) => setTicker(event.target.value)}
              placeholder={market === "US" ? "例如：VOO" : "例如：0050、0056"}
              autoCapitalize="characters"
              className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </label>
        ) : null}

        <label className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">
            {kind === "stock" ? "券商／平台" : "銀行／平台"}
          </span>
          <input
            value={institution}
            onChange={(event) => setInstitution(event.target.value)}
            placeholder={kind === "stock" ? "例如：國泰證券" : "例如：中華郵政、Touch n Go"}
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          />
        </label>

        {kind !== "stock" ? <div className="grid grid-cols-2 gap-2">
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-[var(--muted)]">金額</span>
            <input
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              inputMode="decimal"
              placeholder="0"
              className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm tabular-nums outline-none focus:border-[var(--accent)]"
            />
          </label>
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-[var(--muted)]">
              年利率 %
            </span>
            <input
              value={rate}
              onChange={(event) => setRate(event.target.value)}
              inputMode="decimal"
              placeholder="0"
              className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm tabular-nums outline-none focus:border-[var(--accent)]"
            />
          </label>
        </div> : null}

        {kind !== "stock" ? <div>
          <span className="mb-1.5 block text-xs text-[var(--muted)]">計息方式</span>
          <div className="grid grid-cols-4 gap-1.5">
            {COMPOUNDING_OPTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={compounding === item.id}
                onClick={() => setCompounding(item.id)}
                className={[
                  "min-h-11 rounded-xl px-1 text-xs transition active:scale-95",
                  compounding === item.id
                    ? "border border-[#A7DCC7] bg-[#E9F5F0] font-semibold text-[#08785C]"
                    : "border border-[var(--line)] bg-[var(--paper)] text-[var(--muted)]",
                ].join(" ")}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div> : null}

        {kind !== "stock" ? <div className="grid grid-cols-2 gap-2">
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-[var(--muted)]">起息日</span>
            <input
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
              className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </label>
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-[var(--muted)]">
              到期日（可空）
            </span>
            <input
              type="date"
              value={maturity}
              onChange={(event) => setMaturity(event.target.value)}
              className="min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-2 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </label>
        </div> : null}

        {kind !== "stock" && previewMonthly > 0 ? (
          <p className="rounded-xl bg-[var(--paper)] px-3 py-2 text-xs leading-relaxed text-[var(--muted)]">
            預估月利息{" "}
            <span className="tabular-nums text-[var(--ink)]">
              {formatMoney(previewMonthly, currency)}
            </span>
            ，年利息{" "}
            <span className="tabular-nums text-[var(--ink)]">
              {formatMoney(previewYearly, currency)}
            </span>
            。記入帳本時只會新增收入，不會改本金。
          </p>
        ) : null}

        <label className="block">
          <span className="mb-1 block text-xs text-[var(--muted)]">備註</span>
          <input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="可選"
            className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          />
        </label>

        {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}

        <button
          type="submit"
          disabled={saving}
          className="min-h-12 w-full rounded-xl border border-[#A7DCC7] bg-[#E9F5F0] px-4 text-sm font-semibold text-[#08785C] transition hover:bg-[#DDF0E8] active:scale-[0.99] disabled:opacity-60"
        >
          {saving ? "儲存中…" : holding ? "更新" : "新增"}
        </button>
        {holding && onDelete ? (
          <div className="flex justify-center">
            <button
              type="button"
              disabled={saving}
              onClick={() => void onDelete(holding)}
              className="min-h-11 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-[11px] font-medium text-[#556377] shadow-2xs transition hover:text-[#0F172A] active:scale-95 disabled:opacity-60"
            >
              刪除這項資產
            </button>
          </div>
        ) : null}
      </form>
    </FormSheet>
  );
}
