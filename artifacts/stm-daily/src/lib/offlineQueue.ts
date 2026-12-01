import { useEffect, useState } from "react";
import { authClient, submitShift, supabase, ShiftPayload } from "./supabase";

/*
  ══════════════════════════════════════════════════════════════
  OPTIONAL — stronger duplicate protection
  ══════════════════════════════════════════════════════════════
  The client already guards against duplicate submissions (see
  flushQueue() below), but for a belt-and-suspenders server-side
  guarantee, run this once in the Supabase SQL editor:

  ALTER TABLE daily_sales_reports
    ADD COLUMN IF NOT EXISTS client_submission_id text UNIQUE;
  ══════════════════════════════════════════════════════════════
*/

const QUEUE_KEY = "stm_daily_offline_queue";
const RETRY_INTERVAL_MS = 20_000;

export type QueueStatus = "pending" | "syncing" | "synced";

export interface LinkedExpensePayload {
  profileId?: string;
  profileName?: string;
  amount: number;
  txnType: "payment" | "debt";
  /** Typed by staff; saved on the linked profile instead of the default wording. */
  note?: string;
  txnNumber: string;
  localDateTimeStr: string;
  employeeName: string;
}

export interface QueuedShift {
  id: string;
  payload: ShiftPayload;
  linkedExpenses: LinkedExpensePayload[];
  createdAt: number;
  attempts: number;
  lastError?: string;
  status: QueueStatus;
  syncedAt?: number;
  reportSaved?: boolean;
}

const SYNCED_RETENTION_MS = 10 * 60_000; // keep "synced" items around briefly so the UI can show a confirmation

// ─── Storage ────────────────────────────────────────────────────────────────
function loadQueue(): QueuedShift[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveQueue(queue: QueuedShift[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

// ─── Pub-sub ────────────────────────────────────────────────────────────────
type Listener = () => void;
const listeners = new Set<Listener>();

function emitChange() {
  listeners.forEach(l => l());
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ─── Queue operations ───────────────────────────────────────────────────────
export function getQueue(): QueuedShift[] {
  return loadQueue();
}

export function enqueueShift(
  payload: Omit<ShiftPayload, "client_submission_id">,
  linkedExpenses: LinkedExpensePayload[]
): QueuedShift {
  const id = crypto.randomUUID();
  const item: QueuedShift = {
    id,
    payload: { ...payload, client_submission_id: id },
    linkedExpenses,
    createdAt: Date.now(),
    attempts: 0,
    status: "pending",
  };
  const queue = loadQueue();
  queue.push(item);
  saveQueue(queue);
  emitChange();
  return item;
}

function updateQueueItem(id: string, patch: Partial<QueuedShift>) {
  const queue = loadQueue();
  const idx = queue.findIndex(q => q.id === id);
  if (idx === -1) return;
  queue[idx] = { ...queue[idx], ...patch };
  saveQueue(queue);
  emitChange();
}

function pruneSynced() {
  const cutoff = Date.now() - SYNCED_RETENTION_MS;
  const queue = loadQueue();
  const kept = queue.filter(q => q.status !== "synced" || (q.syncedAt ?? 0) > cutoff);
  if (kept.length !== queue.length) {
    saveQueue(kept);
    emitChange();
  }
}

/** Status of a specific queued shift, for UI that needs to track one submission. "synced" also covers the case where the item has already been pruned from the queue. */
export function getItemStatus(id: string): QueueStatus {
  const item = loadQueue().find(q => q.id === id);
  return item ? item.status : "synced";
}

// ─── Linked-expense side effects (debt_transactions / debt_profiles) ────────
// This app is anonymous by design, and the anon role has no direct access to
// debt_profiles/debt_transactions. The insert + balance/score adjustment is
// done by a narrow SECURITY DEFINER RPC instead, which applies the balance
// as a server-computed delta so a caller can't set an absolute balance.
/**
 * "<what> — <staff name>". The part after " — " is who recorded it: the salary
 * function reads it as the reporter, so a " — " inside the note is softened.
 */
export function linkedNote(note: string | undefined, employeeName: string): string {
  const what = (note ?? "").replace(/\s+—\s+/g, " - ").trim().slice(0, 200) || "Payment via Daily Shift";
  return `${what} — ${employeeName}`;
}

async function replayLinkedExpenses(linkedExpenses: LinkedExpensePayload[]) {
  for (const expense of linkedExpenses) {
    if (!expense.profileId) continue;
    const paymentAmt = expense.txnType === "debt" ? expense.amount : -expense.amount;

    await supabase.rpc("record_daily_app_debt_entry", {
      p_profile_id: expense.profileId,
      p_amount: paymentAmt,
      p_transaction_number: expense.txnNumber,
      p_note: linkedNote(expense.note, expense.employeeName),
      p_date: expense.localDateTimeStr,
    });
  }
}

async function replayNamedExpenses(linkedExpenses: LinkedExpensePayload[]) {
  for (const expense of linkedExpenses) {
    if (!expense.profileName) continue;
    const { data, error } = await authClient.rpc("record_daily_app_named_debt_entry", {
      p_name: expense.profileName,
      p_amount: expense.amount,
      p_transaction_number: expense.txnNumber,
      p_note: linkedNote(expense.note, expense.employeeName),
      p_date: expense.localDateTimeStr,
    });
    if (error || data !== true) return error?.message ?? "Could not sync named debt entry";
  }
  return null;
}

// ─── Flush ──────────────────────────────────────────────────────────────────
let flushing = false;

export async function flushQueue(): Promise<void> {
  if (flushing) return; // avoid overlapping flush passes (online event + interval firing together)
  flushing = true;
  try {
    pruneSynced();

    if (typeof navigator !== "undefined" && !navigator.onLine) return;

    // Snapshot pending items — process serially so linked debt_profiles
    // read-modify-write stays correct across items.
    const pending = loadQueue().filter(q => q.status === "pending" || (q.status === "syncing" && q.reportSaved));

    for (const item of pending) {
      updateQueueItem(item.id, { status: "syncing" });

      if (!item.reportSaved) {
        const { error } = await submitShift(item.payload);
        if (error) {
          updateQueueItem(item.id, { status: "pending", lastError: error.message, attempts: item.attempts + 1 });
          if (!navigator.onLine) break;
          continue;
        }
        updateQueueItem(item.id, { reportSaved: true });
      }

      const namedError = await replayNamedExpenses(item.linkedExpenses);
      if (namedError) {
        updateQueueItem(item.id, { status: "pending", lastError: namedError, attempts: item.attempts + 1 });
        if (!navigator.onLine) break;
        continue;
      }

      try {
        await replayLinkedExpenses(item.linkedExpenses);
      } catch {
        // best-effort, same as the original inline implementation — the main
        // report already saved successfully, so don't block on this.
      }

      updateQueueItem(item.id, { status: "synced", syncedAt: Date.now() });
    }
  } finally {
    flushing = false;
  }
}

// ─── React hooks ────────────────────────────────────────────────────────────
const SYNCED_FLASH_MS = 2_500;

function countPending() {
  return getQueue().filter(q => q.status !== "synced").length;
}

export function useOfflineSync() {
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [pendingCount, setPendingCount] = useState(countPending);
  const [justSynced, setJustSynced] = useState(false);

  useEffect(() => {
    let flashTimer: ReturnType<typeof setTimeout> | undefined;
    let prevPending = countPending();

    const refreshPendingCount = () => {
      const next = countPending();
      if (prevPending > 0 && next === 0) {
        setJustSynced(true);
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => setJustSynced(false), SYNCED_FLASH_MS);
      }
      prevPending = next;
      setPendingCount(next);
    };
    const unsubscribe = subscribe(refreshPendingCount);

    function handleOnline() {
      setIsOnline(true);
      flushQueue();
    }
    function handleOffline() {
      setIsOnline(false);
    }

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    flushQueue();

    const interval = setInterval(() => {
      if (navigator.onLine && getQueue().some(q => q.status !== "synced")) {
        flushQueue();
      }
    }, RETRY_INTERVAL_MS);

    return () => {
      unsubscribe();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(interval);
      clearTimeout(flashTimer);
    };
  }, []);

  return { isOnline, pendingCount, justSynced };
}

/** Tracks the live status of one specific queued shift (e.g. for the Success screen). */
export function useQueueItemStatus(id: string | null): QueueStatus | null {
  const [status, setStatus] = useState<QueueStatus | null>(id ? getItemStatus(id) : null);

  useEffect(() => {
    if (!id) { setStatus(null); return; }
    setStatus(getItemStatus(id));
    const unsubscribe = subscribe(() => setStatus(getItemStatus(id)));
    return unsubscribe;
  }, [id]);

  return status;
}
