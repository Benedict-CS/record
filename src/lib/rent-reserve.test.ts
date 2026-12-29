import { matchRentReserve, parseRentReserve, type RentReserve } from "./rent-reserve";
import { MONTHLY_RENT_RESERVE_TWD } from "./taiwan-business-day";

function same(actual: unknown, expected: unknown, message: string) {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${message}: got ${a}, expected ${b}`);
}

const account = (at: string, amount?: unknown) => ({
  updated_at: at,
  user_metadata: { username: "account", ...(amount === undefined ? {} : { rent_reserve_twd: amount }) },
});
const T1 = "2026-12-30T08:00:00.5Z";
const T2 = "2026-12-30T09:00:00.123456Z";

same(parseRentReserve("12345"), { amount: 12345 }, "the bare number of older versions is read");
same(parseRentReserve(String(MONTHLY_RENT_RESERVE_TWD)), null, "the usual amount was never typed");
same(parseRentReserve('{"amount":0,"unsent":true}'), { amount: 0, unsent: true }, "zero is an amount");
for (const broken of [null, "", "abc", "-5", "1.5", "2000000", "null", "{}", '{"amount":"9"}']) {
  same(parseRentReserve(broken), null, `not an amount: ${broken}`);
}

same(matchRentReserve(null, account(T1)), { keep: null, send: false }, "nothing typed anywhere");
same(
  matchRentReserve(null, account(T1, 12000)),
  { keep: { amount: 12000, at: T1 }, send: false },
  "a new phone takes the amount of the account",
);
same(
  matchRentReserve({ amount: 12345 }, account(T1)),
  { keep: { amount: 12345 }, send: true },
  "an amount typed before the account kept one is sent",
);
same(
  matchRentReserve({ amount: 12345 }, account(T1, 12000)),
  { keep: { amount: 12000, at: T1 }, send: false },
  "and gives way when another device was first",
);

const known: RentReserve = { amount: 12000, at: T2 };
same(
  matchRentReserve(known, account(T1, 11000)),
  { keep: known, send: false },
  "the older sign-in stored on this device changes nothing",
);
same(
  matchRentReserve(known, account(T1)),
  { keep: known, send: false },
  "nor does one from before the account kept an amount",
);
same(
  matchRentReserve({ amount: 11000, at: T1 }, account(T2, 12000)),
  { keep: { amount: 12000, at: T2 }, send: false },
  "a change made on another device arrives",
);

const typed: RentReserve = { amount: 13000, at: T1, unsent: true };
same(
  matchRentReserve(typed, account(T2, 12000)),
  { keep: typed, send: true },
  "what was just typed here is sent, also after a try without a network",
);
same(
  matchRentReserve(typed, account(T2, 13000)),
  { keep: { amount: 13000, at: T2 }, send: false },
  "once the account has it, it is no longer waiting",
);

console.log("rent reserve tests ok");
