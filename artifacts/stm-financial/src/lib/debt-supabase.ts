import { supabase } from "./supabase";
export { supabase };

/*
  ══════════════════════════════════════════════════════════════
  REQUIRED SUPABASE SETUP — run these SQL statements once
  in your Supabase project → SQL Editor:

  CREATE TABLE debt_profiles (
    id              uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    name            text NOT NULL,
    age             integer,
    relation        text NOT NULL DEFAULT 'Other',
    phone_number    text,
    phone_numbers   text[] NOT NULL DEFAULT '{}',
    date            date NOT NULL DEFAULT CURRENT_DATE,
    total_debt      numeric,
    current_balance numeric NOT NULL DEFAULT 0,
    score           integer NOT NULL DEFAULT 50,
    last_payment_at timestamptz,
    credit_limit    numeric,
    payment_due_date date,
    credit_alert_fired  boolean NOT NULL DEFAULT false,
    overdue_alert_fired boolean NOT NULL DEFAULT false,
    created_at      timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE debt_transactions (
    id                 uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    profile_id         uuid NOT NULL REFERENCES debt_profiles(id) ON DELETE CASCADE,
    amount             numeric NOT NULL,
    date               date NOT NULL DEFAULT CURRENT_DATE,
    note               text,
    transaction_number text NOT NULL,
    source             text NOT NULL DEFAULT 'manual',
    product_type       text,
    price_per_liter    numeric,
    liters             numeric,
    gallons            numeric,
    highlighted        boolean NOT NULL DEFAULT false,
    created_at         timestamptz NOT NULL DEFAULT now()
  );

  -- MIGRATION (if debt_transactions already exists, add fuel + gallons columns
  -- AND change date column to timestamptz to preserve time-of-day):
  ALTER TABLE debt_transactions
    ADD COLUMN IF NOT EXISTS product_type    text,
    ADD COLUMN IF NOT EXISTS price_per_liter numeric,
    ADD COLUMN IF NOT EXISTS liters          numeric,
    ADD COLUMN IF NOT EXISTS gallons         numeric,
    ADD COLUMN IF NOT EXISTS highlighted     boolean NOT NULL DEFAULT false;

  -- Run this separately to upgrade the date column to full timestamp:
  ALTER TABLE debt_transactions
    ALTER COLUMN date TYPE timestamptz USING (date::timestamptz);

  -- Enable RLS + permissive policies (adjust for production):
  ALTER TABLE debt_profiles ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "allow_all" ON debt_profiles USING (true) WITH CHECK (true);
  ALTER TABLE debt_transactions ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "allow_all" ON debt_transactions USING (true) WITH CHECK (true);

  -- MIGRATION (if table already exists, add new columns):
  ALTER TABLE debt_profiles
    ADD COLUMN IF NOT EXISTS age integer,
    ADD COLUMN IF NOT EXISTS phone_numbers text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS credit_limit numeric,
    ADD COLUMN IF NOT EXISTS payment_due_date date,
    ADD COLUMN IF NOT EXISTS credit_alert_fired boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS overdue_alert_fired boolean NOT NULL DEFAULT false;
  ══════════════════════════════════════════════════════════════
*/

export const DEBT_TABLES = {
  PROFILES: "debt_profiles",
  TRANSACTIONS: "debt_transactions",
} as const;

export type DebtRelation = "Friends" | "Family" | "Own" | "Contract" | "Vendor" | "Employee" | "On Paper" | "Other";
export const RELATIONS: DebtRelation[] = ["Friends", "Family", "Own", "Contract", "Vendor", "Employee", "On Paper", "Other"];
/** Relations offered in the Debt Tracker — employees live on the Salary page instead. */
export const DEBT_RELATIONS: DebtRelation[] = RELATIONS.filter(r => r !== "Employee");

/** Simple-expense flow: no fuel/product fields. */
export const NO_SCORE_RELATIONS = new Set<DebtRelation>(["Own", "Family", "On Paper"]);

export type DebtProfile = {
  id: string;
  name: string;
  age: number | null;
  relation: DebtRelation;
  phone_number: string | null;
  phone_numbers: string[];
  date: string;
  total_debt: number | null;
  current_balance: number;
  score: number;
  last_payment_at: string | null;
  credit_limit: number | null;
  payment_due_date: string | null;
  credit_alert_fired: boolean;
  overdue_alert_fired: boolean;
  created_at: string;
};

/** Excluded from the "external receivables" total (Debt Tracker widget + Dashboard widget). */
export const RECEIVABLES_EXCLUDED_RELATIONS =
  new Set<DebtRelation>(["Family", "Own", "Employee", "On Paper"]);

export function computeReceivables(
  profiles: Pick<DebtProfile, "relation" | "current_balance">[]
): { owed: number; activeCount: number } {
  const external = profiles.filter(p => !RECEIVABLES_EXCLUDED_RELATIONS.has(p.relation));
  return {
    owed: external.reduce((s, p) => s + Math.max(0, p.current_balance), 0),
    activeCount: external.filter(p => p.current_balance > 0).length,
  };
}

/** Debt Tracker tab grouping — also used by the Dashboard's "Debt by Category" chart. */
// Employees aren't a debt category any more: they have their own Salary page.
export type DebtCategoryId = "normal" | "own_family" | "on_paper";

export const DEBT_CATEGORY_RELATIONS: Record<DebtCategoryId, DebtRelation[]> = {
  normal:     ["Friends", "Contract", "Vendor", "Other"],
  own_family: ["Own", "Family"],
  on_paper:   ["On Paper"],
};

export const DEBT_CATEGORY_LABELS: Record<DebtCategoryId, string> = {
  normal:     "Normal / Other",
  own_family: "Own & Family",
  on_paper:   "On Paper",
};

export type DebtTransaction = {
  id: string;
  profile_id: string;
  amount: number;
  date: string;
  note: string | null;
  transaction_number: string;
  source: "manual" | "daily_app";
  product_type: string | null;
  price_per_liter: number | null;
  liters: number | null;
  gallons: number | null;
  highlighted: boolean;
  created_at: string;
};

/**
 * Combines a user-selected date (YYYY-MM-DD) with the current local time
 * so that multiple entries on the same day stay in chronological order.
 * PostgreSQL accepts the resulting ISO string in both `date` and `timestamptz` columns.
 */
export function combineDateWithCurrentTime(dateStr: string): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${dateStr}T${hh}:${mm}:${ss}`;
}

export function generateTxnNumber(): string {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const r = Math.floor(Math.random() * 90000) + 10000;
  return `TXN-${d}-${r}`;
}

/** Simple profiles can start with debt that was never posted as a transaction. */
export function debtOpeningBalance(profile: Pick<DebtProfile, "relation" | "total_debt">): number {
  return NO_SCORE_RELATIONS.has(profile.relation) ? Number(profile.total_debt ?? 0) : 0;
}

export function balanceFromDebtHistory(
  profile: Pick<DebtProfile, "relation" | "total_debt">,
  amounts: Iterable<number>,
): number {
  let balance = debtOpeningBalance(profile);
  for (const amount of amounts) balance += Number(amount);
  return balance;
}

export async function fetchDebtHistory(profileId: string) {
  const transactions: DebtTransaction[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(DEBT_TABLES.TRANSACTIONS)
      .select("*").eq("profile_id", profileId).order("id").range(from, from + 999);
    if (error) return { data: null, error };
    if (!data?.length) break;
    transactions.push(...data as DebtTransaction[]);
    if (data.length < 1000) break;
  }
  return { data: transactions, error: null };
}

export type RepaymentSummary = {
  /** Everything they've owed: debts recorded as transactions, plus any starting balance that has no transaction. */
  borrowed: number;
  /** Everything they've paid back. */
  repaid: number;
  /** Still owed (never below 0). */
  remaining: number;
  /** Paid more than they owed. */
  overpaid: number;
  /** Share of `borrowed` that has been repaid, 0–100. */
  percent: number;
};

/**
 * How much of a person's debt has been repaid, from their transactions
 * (debts are positive amounts, payments negative) and current balance.
 * A starting balance entered without a transaction (e.g. Family/Own
 * profiles) counts as borrowed, so borrowed − repaid always equals the balance.
 */
export function repaymentSummary(amounts: number[], currentBalance: number): RepaymentSummary {
  let fromTxns = 0;
  let repaid = 0;
  let net = 0;
  for (const a of amounts) {
    if (!Number.isFinite(a)) continue;
    net += a;
    if (a > 0) fromTxns += a;
    else repaid += -a;
  }
  const opening = currentBalance - net;          // balance not explained by transactions
  const borrowed = fromTxns + Math.max(0, opening);
  const remaining = Math.max(0, currentBalance);
  const overpaid = Math.max(0, -currentBalance);
  const percent = borrowed > 0 ? Math.min(100, (repaid / borrowed) * 100) : repaid > 0 ? 100 : 0;
  return { borrowed, repaid, remaining, overpaid, percent };
}

/** "72%", "99.5%", "100%" — never rounds up to 100% while something is still owed. */
export function fmtPercent(p: number, remaining = 0): string {
  if (remaining > 0 && p >= 99.5) return `${Math.min(99.9, Math.floor(p * 10) / 10)}%`;
  return `${Math.round(p)}%`;
}

export function mmkFmt(val: number | null | undefined, showSign = false) {
  if (val == null) return "—";
  const sign = showSign && val > 0 ? "+" : "";
  return sign + new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(val) + " MMK";
}

export function formatPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length <= 2) return digits;
  return digits.slice(0, 2) + "-" + digits.slice(2, 11);
}

export function getDisplayPhones(profile: DebtProfile): string[] {
  if (profile.phone_numbers && profile.phone_numbers.length > 0) {
    return profile.phone_numbers.filter(Boolean);
  }
  if (profile.phone_number) return [profile.phone_number];
  return [];
}
