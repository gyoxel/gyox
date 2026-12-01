// Pure calculation engine. No DB access here — everything is derived from
// the expense list + settings so that changing any input automatically
// recalculates every dependent number. Nothing is ever hardcoded per-month.
import {
  type MonthId,
  addMonths,
  compareMonths,
  dayOf,
  monthKey,
  monthLabelFr,
  monthOfDateStr,
  parseMonthKey,
} from "./date";
import type { CreditRealState, Expense, MonthSummary, MonthlyOccurrence, Payment, PaymentStatus } from "./types";

interface CreditScheduleEntry {
  monthKey: string;
  remainingBefore: number;
  payment: number;
  remainingAfter: number;
}

const SAFETY_MONTHS_CAP = 1200; // 100 years, prevents runaway loops

/**
 * The amount set for one month only ("montant de ce mois"), if any. Never 0
 * for a credit (an installment always pays something).
 */
function customAmountFor(expense: Expense, key: string): number | null {
  const custom = expense.monthAmounts?.[key];
  if (custom == null || !Number.isFinite(custom) || custom < 0) return null;
  if (expense.type === "credit" && custom <= 0) return null;
  return custom;
}

/**
 * Deleting an expense that comes back every month and began before `current`:
 * it stops from `current` on instead — the months before, paid and counted,
 * stay (in the Solde, the bilan, the history). A debt, a one-off expense or
 * one that began this month is deleted.
 */
export function stopsInsteadOfDelete(expense: Pick<Expense, "type" | "frequency" | "startDate">, current: MonthId): boolean {
  return expense.type !== "credit" && expense.frequency === "monthly" && compareMonths(monthOfDateStr(expense.startDate), current) < 0;
}

/**
 * « Pas ce mois-ci »: a month set to 0 DH. Any other expense: nothing that
 * month. A credit: no installment that month — the next ones and its end
 * move a month later.
 */
export function isMonthSkipped(expense: Pick<Expense, "monthAmounts">, key: string): boolean {
  return expense.monthAmounts?.[key] === 0;
}

/** What an expense costs in month `key`: that month's own amount, else its usual one. */
export function getAmountForMonth(expense: Expense, key: string): number {
  return customAmountFor(expense, key) ?? expense.amount;
}

/**
 * How far a credit's installments moved it from its plan: what each one
 * paid (its parts added up) minus what it should have — the usual
 * installment for a month with its own amount (+200 for 1200 instead of
 * 1000), else what was due when it was paid (−600 for 400 paid of 1000).
 * The difference ends up on the last installment.
 */
function creditCustomDrift(expense: Expense, creditPayments: Payment[]): number {
  const slots = new Map<number, { due: number; paid: number; monthKey: string | null }>();
  for (const p of creditPayments) {
    const slot = slots.get(p.slotIndex ?? 0) ?? { due: 0, paid: 0, monthKey: null };
    if ((p.part ?? 0) === 0) {
      slot.due = p.amountDue;
      slot.monthKey = p.monthKey;
    }
    slot.paid += p.amountPaid;
    slots.set(p.slotIndex ?? 0, slot);
  }
  let drift = 0;
  for (const slot of slots.values()) {
    const custom = slot.monthKey != null && customAmountFor(expense, slot.monthKey) != null;
    drift += custom ? slot.paid - expense.amount : slot.paid - slot.due;
  }
  return round2(drift);
}

/**
 * A credit's installment in month `key`, `remaining` being still owed: that
 * month's own amount if it has one; else the usual one, except the last
 * installment of the plan takes whatever is left. So paying 400 instead of
 * 500 on a 1000 credit makes the next one 600; paying 1200 instead of 1000 on
 * a 5000 one keeps 1000, 1000, 1000 and makes the last one 800. `drift`: see
 * creditCustomDrift — the plan's count of installments doesn't move with it.
 */
function creditInstallment(expense: Expense, key: string, remaining: number, drift: number): number {
  const custom = customAmountFor(expense, key);
  if (custom != null) return round2(Math.min(custom, remaining));
  const normalLeft = Math.ceil(round2(remaining + drift) / expense.amount - 1e-9);
  return normalLeft <= 1 ? round2(remaining) : round2(Math.min(expense.amount, remaining));
}

/** A credit's installments, one a month from `from`, until `remaining` is paid. */
function creditInstallmentsFrom(
  expense: Expense,
  remaining: number,
  drift: number,
  from: MonthId,
): (CreditScheduleEntry & { month: MonthId })[] {
  const out: (CreditScheduleEntry & { month: MonthId })[] = [];
  if (expense.amount <= 0) return out;
  let m = from;
  let guard = 0;
  while (remaining > 0.005 && guard < SAFETY_MONTHS_CAP) {
    const key = monthKey(m);
    if (isMonthSkipped(expense, key)) {
      // Nothing this month: the installment waits for the next one.
      m = addMonths(m, 1);
      guard++;
      continue;
    }
    const payment = creditInstallment(expense, key, remaining, drift);
    if (customAmountFor(expense, key) != null) drift = round2(drift + payment - expense.amount);
    const remainingAfter = Math.max(0, round2(remaining - payment));
    out.push({ month: m, monthKey: key, remainingBefore: round2(remaining), payment, remainingAfter });
    remaining = remainingAfter;
    m = addMonths(m, 1);
    guard++;
  }
  return out;
}

/**
 * Computes the full month-by-month payoff schedule for a credit from its
 * start date until the remaining balance reaches zero. The final payment is
 * automatically capped to whatever balance remains (never goes negative).
 */
export function computeCreditSchedule(expense: Expense): CreditScheduleEntry[] {
  if (expense.type !== "credit" || expense.creditInitialAmount == null) return [];
  if (expense.creditInitialAmount <= 0) return [];
  if (expense.amount <= 0) return [];
  return creditInstallmentsFrom(expense, expense.creditInitialAmount, 0, monthOfDateStr(expense.startDate)).map(
    ({ monthKey, remainingBefore, payment, remainingAfter }) => ({ monthKey, remainingBefore, payment, remainingAfter }),
  );
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function getCreditEndMonth(expense: Expense): MonthId | null {
  const schedule = computeCreditSchedule(expense);
  if (schedule.length === 0) return null;
  return parseMonthKey(schedule[schedule.length - 1].monthKey);
}

/**
 * The effective end month of an expense: for a credit it's calculated from
 * the payoff schedule; otherwise it's the expense's own endDate (or null =
 * permanent / never ends).
 */
export function getEffectiveEndMonth(
  expense: Expense,
  byId: Map<string, Expense>,
  seen: Set<string> = new Set(),
): MonthId | null {
  if (seen.has(expense.id)) return null; // guard against circular links
  seen.add(expense.id);

  if (expense.type === "credit") return getCreditEndMonth(expense);
  if (expense.frequency === "one-time") return monthOfDateStr(expense.startDate);
  if (expense.endDate) return monthOfDateStr(expense.endDate);
  return null;
}

export type DisplayColor = "orange" | "red" | "blue";

/**
 * The color an expense is shown in, everywhere (dots, borders, bars, the
 * statistics chart):
 * - orange: permanent expenses;
 * - red: any other expense (temporary, one-time, daret);
 * - blue: every credit, short or long.
 */
export function getExpenseDisplayColor(expense: Expense): DisplayColor {
  if (expense.type === "permanent") return "orange";
  if (expense.type !== "credit") return "red";
  return "blue";
}

export function getOccurrenceForMonth(
  expense: Expense,
  m: MonthId,
  byId: Map<string, Expense>,
): MonthlyOccurrence | null {
  if (!expense.active) return null;

  const start = monthOfDateStr(expense.startDate);
  if (compareMonths(m, start) < 0) return null;

  if (expense.type === "credit") {
    const schedule = computeCreditSchedule(expense);
    const entry = schedule.find((e) => e.monthKey === monthKey(m));
    if (!entry || entry.payment <= 0) return null;
    return {
      expense,
      amount: entry.payment,
      remainingAfter: entry.remainingAfter,
      isFinalCreditPayment: entry.remainingAfter === 0,
    };
  }

  if (expense.frequency === "one-time") {
    // Paid another amount than planned: that one.
    return compareMonths(m, start) === 0 ? { expense, amount: getAmountForMonth(expense, monthKey(m)) } : null;
  }

  // Recurring monthly expense (permanent, or temporary following an end date / link)
  const effectiveEnd = getEffectiveEndMonth(expense, byId);
  if (effectiveEnd && compareMonths(m, effectiveEnd) > 0) return null;
  // This month only may have its own amount (0: nothing this month).
  const amount = getAmountForMonth(expense, monthKey(m));
  return amount > 0 ? { expense, amount } : null;
}

export function getMonthSummary(expenses: Expense[], m: MonthId, salary: number): MonthSummary {
  const byId = new Map(expenses.map((e) => [e.id, e]));
  const occurrences: MonthlyOccurrence[] = [];
  for (const e of expenses) {
    const occ = getOccurrenceForMonth(e, m, byId);
    if (occ) occurrences.push(occ);
  }

  // Grouped by type (not by the legacy manual `color` field): permanent,
  // credits, and everything else (temporary, one-time, darets).
  const sumWhere = (keep: (e: Expense) => boolean) =>
    round2(occurrences.filter((o) => keep(o.expense)).reduce((s, o) => s + o.amount, 0));

  const totalPermanent = sumWhere((e) => e.type === "permanent");
  const totalCredit = sumWhere((e) => e.type === "credit");
  const totalTemporary = sumWhere((e) => e.type !== "permanent" && e.type !== "credit");
  const totalExpenses = round2(totalPermanent + totalCredit + totalTemporary);

  return {
    month: m,
    monthKey: monthKey(m),
    label: monthLabelFr(m),
    salary,
    occurrences: occurrences.sort((a, b) => b.amount - a.amount),
    totalExpenses,
    totalPermanent,
    totalCredit,
    totalTemporary,
    remaining: round2(salary - totalExpenses),
  };
}

export function getForecast(
  expenses: Expense[],
  salary: number,
  startMonth: MonthId,
  count: number,
): MonthSummary[] {
  const out: MonthSummary[] = [];
  let m = startMonth;
  for (let i = 0; i < count; i++) {
    out.push(getMonthSummary(expenses, m, salary));
    m = addMonths(m, 1);
  }
  return out;
}


// ---------------------------------------------------------------------------
// Real payment tracking. Everything above this line is the theoretical
// schedule (assumes every payment happens exactly on time) and is left
// untouched — it still drives Budget's monthly totals and forecasts.
// Below is the *actual* picture, built from confirmed Payment rows.
// ---------------------------------------------------------------------------

const MAX_ARREARS_SCAN_MONTHS = 600; // 50 years, safety cap for the scan loop

/**
 * Real-time state of a credit: how much has actually been paid (not
 * assumed from elapsed calendar time), what's really left, and whether the
 * next installment is overdue. A missed installment never stacks onto the
 * next month's due amount — it simply pushes every later installment (and
 * the projected end date) back by one month, which falls out naturally here
 * because `remaining` only decreases on a confirmed payment.
 */
/** The month a credit's installment number `paidSlots + 1` falls in, from
 *  `start`, months set to « pas ce mois-ci » skipped. */
function slotMonth(expense: Expense, start: MonthId, paidSlots: number): MonthId {
  let m = start;
  let n = 0;
  for (let guard = 0; guard < SAFETY_MONTHS_CAP; guard++) {
    if (!isMonthSkipped(expense, monthKey(m))) {
      if (n === paidSlots) return m;
      n++;
    }
    m = addMonths(m, 1);
  }
  return addMonths(start, paidSlots);
}

export function getCreditRealState(
  expense: Expense,
  payments: Payment[],
  currentMonth: MonthId,
): CreditRealState {
  const initial = expense.creditInitialAmount ?? 0;
  const creditPayments = payments.filter((p) => p.expenseId === expense.id && p.slotIndex != null);
  const paidTotal = round2(creditPayments.reduce((s, p) => s + p.amountPaid, 0));
  const remaining = Math.max(0, round2(initial - paidTotal));
  // An installment paid in several times is one installment.
  const paidSlots = creditPayments.filter((p) => (p.part ?? 0) === 0).length;
  const start = monthOfDateStr(expense.startDate);

  if (remaining <= 0 && paidSlots > 0) {
    // The real completion month is whichever real month the last
    // confirmed installment actually landed in (stored on the payment
    // itself), not a schedule guess — accurate whether it finished early,
    // late, or exactly on the theoretical pace.
    const lastPaymentMonth = creditPayments.reduce<string | null>(
      (max, p) => (p.monthKey && (!max || p.monthKey > max) ? p.monthKey : max),
      null,
    );
    return {
      paidTotal,
      remaining: 0,
      paidSlots,
      pendingAmount: 0,
      isOverdue: false,
      status: "completed",
      projectedEndMonth: lastPaymentMonth ? parseMonthKey(lastPaymentMonth) : addMonths(start, paidSlots - 1),
      dueMonth: null,
    };
  }

  // Nothing paid yet and the credit's own start date hasn't arrived —
  // genuinely hasn't begun. (If something HAS been paid — an advance
  // payment made before the start month, e.g. via the Dashboard's month
  // carousel — this falls through to the general case below instead of
  // discarding that real payment.)
  if (paidSlots === 0 && compareMonths(currentMonth, start) < 0) {
    return {
      paidTotal: 0,
      remaining: initial,
      paidSlots: 0,
      pendingAmount: 0,
      isOverdue: false,
      status: "not-started",
      projectedEndMonth: null,
      dueMonth: null,
    };
  }

  // The calendar month the next installment would naturally fall in, had
  // every prior one been paid exactly on schedule from `start`.
  // (Months set to « pas ce mois-ci » hold no installment: skipped.)
  const scheduleMonth = slotMonth(expense, start, paidSlots);
  // Behind schedule only if we're evaluating a month that's already past
  // where the next installment was due; evaluating a month before that
  // (e.g. paying ahead) is never "overdue".
  const isOverdue = compareMonths(currentMonth, scheduleMonth) > 0;
  const effectiveMonth = isOverdue ? currentMonth : scheduleMonth;
  // The installments still to pay, one a month from the next one's month
  // (months with their own amount included).
  const ahead = creditInstallmentsFrom(expense, remaining, creditCustomDrift(expense, creditPayments), effectiveMonth);
  const pendingAmount = ahead[0]?.payment ?? 0;
  const projectedEndMonth = ahead.length > 0 ? ahead[ahead.length - 1].month : effectiveMonth;

  return {
    paidTotal,
    remaining,
    paidSlots,
    pendingAmount,
    isOverdue,
    status: "in-progress",
    projectedEndMonth,
    dueMonth: scheduleMonth,
  };
}

/**
 * Projects which installment (if any) a credit would owe in a specific
 * FUTURE month, assuming every installment between today and then gets
 * paid on time from here on. Anchored on today's real remaining balance
 * and pace (so any real arrears already baked in up to today still delay
 * things by exactly as many months as missed) — never on the naive
 * theoretical schedule from the credit's original start date, and never
 * repeating today's single pending amount forever. Returns null once the
 * balance would already be fully paid off by `viewMonth`.
 */
export function projectCreditInstallment(
  expense: Expense,
  payments: Payment[],
  viewMonth: MonthId,
  currentMonth: MonthId,
): number | null {
  const installment = projectCreditSchedule(expense, payments, currentMonth).find((i) => compareMonths(i.month, viewMonth) === 0);
  return installment ? installment.payment : null; // null: paid off before viewMonth
}

/**
 * Every installment a credit still has to pay, month by month from the next
 * one, on the same projection as projectCreditInstallment (today's real
 * balance and pace, each one paid on time from here on). Empty once it's
 * paid off.
 */
export function projectCreditSchedule(
  expense: Expense,
  payments: Payment[],
  currentMonth: MonthId,
): { month: MonthId; payment: number }[] {
  const today = getCreditRealState(expense, payments, currentMonth);
  if (today.status === "completed" || expense.amount <= 0) return [];
  const from: MonthId =
    today.status === "not-started"
      ? monthOfDateStr(expense.startDate)
      : today.isOverdue
        ? currentMonth
        : (today.dueMonth ?? currentMonth);
  const creditPayments = payments.filter((p) => p.expenseId === expense.id && p.slotIndex != null);
  return creditInstallmentsFrom(expense, today.remaining, creditCustomDrift(expense, creditPayments), from).map(({ month, payment }) => ({
    month,
    payment,
  }));
}

/**
 * What to *display* as a credit's overall progress: its full original
 * total, including anything repaid before it was entered in the app
 * (`creditPriorPaid`). Display-only — schedules, dues and Disponible keep
 * using creditInitialAmount / getCreditRealState untouched.
 */
export function getCreditDisplayProgress(
  expense: Expense,
  state: CreditRealState,
): { total: number; paid: number; percent: number } {
  const prior = expense.creditPriorPaid ?? 0;
  const total = round2((expense.creditInitialAmount ?? 0) + prior);
  const paid = round2(state.paidTotal + prior);
  const percent = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0;
  return { total, paid, percent };
}

/**
 * A month's payment of an expense, its parts added up: what was paid in
 * all; the month's amount due; the last part's cash / card and time.
 */
export function findPayment(payments: Payment[], expenseId: string, monthKeyValue: string): Payment | undefined {
  const parts = payments.filter((p) => p.expenseId === expenseId && p.monthKey === monthKeyValue);
  if (parts.length <= 1) return parts[0];
  const first = parts.find((p) => (p.part ?? 0) === 0) ?? parts[0];
  const last = parts.reduce((a, b) => (b.paidAt > a.paidAt ? b : a));
  return {
    ...first,
    amountPaid: round2(parts.reduce((s, p) => s + p.amountPaid, 0)),
    paidAt: last.paidAt,
    method: last.method,
  };
}

/**
 * Real payment status of one non-credit occurrence for one specific month
 * (used by the Budget page, which shows per-month truth without merging
 * arrears into later months — that merging is a Dashboard-only concept).
 */
export function getMonthPaymentStatus(
  expense: Expense,
  m: MonthId,
  payments: Payment[],
  currentMonth: MonthId,
): PaymentStatus {
  const key = monthKey(m);
  if (expense.type === "credit") {
    const paidThisMonth = payments.some(
      (p) => p.expenseId === expense.id && p.slotIndex != null && p.monthKey === key,
    );
    if (paidThisMonth) return "paid";
    return compareMonths(m, currentMonth) <= 0 ? "unpaid" : "not-yet-due";
  }
  const payment = findPayment(payments, expense.id, key);
  if (payment && payment.amountPaid >= payment.amountDue - 0.005) return "paid";
  // Paid in part, the month over: what's left went with it.
  if (payment && payment.amountPaid > 0.005 && compareMonths(m, currentMonth) < 0) return "paid";
  return compareMonths(m, currentMonth) <= 0 ? "unpaid" : "not-yet-due";
}

/**
 * Whether an unpaid month stays owed afterwards. Only money owed to someone
 * does — a credit (getCreditRealState: a missed installment pushes the
 * schedule back). Any other expense (permanent, temporary, one-time) belongs
 * to its own month only: not ticked that month means not spent — it's simply
 * gone once the month is over, never carried into the next one.
 */
export function carriesOver(expense: Expense): boolean {
  return expense.type === "credit";
}

export interface UnpaidMonth {
  monthKey: string;
  month: MonthId;
  amountDue: number;
  amountPaid: number;
}

/**
 * Every past-or-current occurrence month of a non-credit expense that isn't
 * fully settled yet, oldest first — the "le montant reste dû jusqu'à ce
 * qu'il soit payé" ledger. Not applicable to credits (they never stack; use
 * getCreditRealState instead).
 */
export function getUnpaidMonths(
  expense: Expense,
  payments: Payment[],
  uptoMonth: MonthId,
  byId: Map<string, Expense>,
): UnpaidMonth[] {
  if (expense.type === "credit") return [];

  const start = monthOfDateStr(expense.startDate);
  if (compareMonths(uptoMonth, start) < 0) return [];

  const unpaid: UnpaidMonth[] = [];
  let m = start;
  let guard = 0;
  while (compareMonths(m, uptoMonth) <= 0 && guard < MAX_ARREARS_SCAN_MONTHS) {
    const occ = getOccurrenceForMonth(expense, m, byId);
    if (occ) {
      const payment = findPayment(payments, expense.id, monthKey(m));
      const paid = payment?.amountPaid ?? 0;
      // A past month paid in part is done: what's left went with it.
      const over = paid > 0.005 && compareMonths(m, uptoMonth) < 0;
      if (occ.amount - paid > 0.005 && !over) {
        unpaid.push({ monthKey: monthKey(m), month: m, amountDue: occ.amount, amountPaid: paid });
      }
    }
    m = addMonths(m, 1);
    guard++;
  }
  return unpaid;
}

export interface LedgerItem {
  expense: Expense;
  amount: number;
  paid: boolean;
  /** What's left of a month paid in part, still to pay this month (the
   *  same expense: "X · reste"). */
  rest?: boolean;
  /** Set to « pas ce mois-ci » (0 DH): nothing to pay that month — a
   *  credit's installment moved a month later. */
  skipped?: boolean;
}

/**
 * Dashboard's "à payer" list for a given month: one row per expense
 * relevant to that month, whether settled or not — a paid item is kept
 * (so the UI can show it struck through) rather than silently dropped, so
 * the checklist looks the same after a reload as it does right after
 * checking something off. Credits never stack (see getCreditRealState) —
 * only one installment can ever be pending at a time. Any other expense only
 * ever shows its own month's occurrence — unpaid in its month means it's
 * gone afterwards (see carriesOver).
 *
 * `currentMonth` is the real calendar month "today" falls in. When
 * `viewMonth` is browsed into the future, arrears are only ever summed up
 * through `currentMonth` (accumulating unpaid months that haven't happened
 * yet makes no sense) and the future month itself shows only its own
 * single occurrence — the "fixed" or "programmed" amount that would fall
 * due that month, per rule 6.
 */
export function getMonthLedgerItems(
  expenses: Expense[],
  payments: Payment[],
  viewMonth: MonthId,
  currentMonth: MonthId,
): LedgerItem[] {
  const byId = new Map(expenses.map((e) => [e.id, e]));
  const items: LedgerItem[] = [];
  const isFuture = compareMonths(viewMonth, currentMonth) > 0;

  for (const expense of expenses) {
    if (!expense.active) continue;

    if (expense.type === "credit") {
      const creditStart = monthOfDateStr(expense.startDate);
      if (compareMonths(viewMonth, creditStart) < 0) continue; // hasn't started as of this month

      // A payment actually settled against this exact month always stays
      // visible here (struck through) — checked first, before any
      // completed/projection logic, so it can never vanish: neither when
      // the credit has since been paid off entirely (which otherwise hides
      // it everywhere) nor when browsing back to a future month whose
      // installment was already paid ahead (which otherwise falls outside
      // the forward projection's range and disappears).
      const settled = findPayment(payments, expense.id, monthKey(viewMonth));
      if (!settled && isMonthSkipped(expense, monthKey(viewMonth))) {
        if (getCreditRealState(expense, payments, viewMonth).status !== "completed") items.push({ expense, amount: 0, paid: true, skipped: true });
        continue;
      }
      if (settled) {
        items.push({ expense, amount: settled.amountPaid, paid: true });
        // Paid in part: the rest stays to pay while the month lasts (then
        // it goes on the last installment).
        const rest = round2(settled.amountDue - settled.amountPaid);
        if (rest > 0.005 && compareMonths(viewMonth, currentMonth) >= 0) items.push({ expense, amount: rest, paid: false, rest: true });
        continue;
      }

      if (isFuture) {
        // A future month must reflect where the payoff schedule will
        // actually be by then — not today's single pending installment
        // repeated forever. Project forward from today's real remaining
        // balance so the credit correctly stops appearing once it would
        // be paid off (rule: e.g. a 1200 DH credit at 500/month shows
        // 500, 500, 200, then nothing — never a 4th month).
        const projected = projectCreditInstallment(expense, payments, viewMonth, currentMonth);
        if (!projected) continue;
        items.push({ expense, amount: projected, paid: false });
        continue;
      }

      const state = getCreditRealState(expense, payments, viewMonth);
      if (state.status === "completed") continue;
      // Due only once the viewed month has actually reached the pending
      // installment's natural month — a payment made ahead of schedule
      // must not make an earlier month look like it's still owed.
      const isDueByNow = state.pendingAmount > 0 && state.dueMonth != null && compareMonths(viewMonth, state.dueMonth) >= 0;
      if (isDueByNow) {
        items.push({ expense, amount: state.pendingAmount, paid: false });
      } else {
        items.push({ expense, amount: expense.amount, paid: true });
      }
      continue;
    }

    const start = monthOfDateStr(expense.startDate);
    if (compareMonths(viewMonth, start) < 0) continue;

    // Only this month's own occurrence: what's paid of it, and while the
    // month lasts what's left of it (once over, the rest goes with it).
    const occ = getOccurrenceForMonth(expense, viewMonth, byId);
    if (!occ) {
      // « Pas ce mois-ci »: still listed (0 DH), so it can be undone.
      if (isMonthSkipped(expense, monthKey(viewMonth)) && getOccurrenceForMonth({ ...expense, monthAmounts: null }, viewMonth, byId)) {
        items.push({ expense, amount: 0, paid: true, skipped: true });
      }
      continue;
    }
    const payment = findPayment(payments, expense.id, monthKey(viewMonth));
    const paidAmount = payment?.amountPaid ?? 0;
    if (paidAmount <= 0.005) {
      items.push({ expense, amount: occ.amount, paid: false });
      continue;
    }
    items.push({ expense, amount: round2(paidAmount), paid: true });
    const rest = round2(occ.amount - paidAmount);
    if (rest > 0.005 && compareMonths(viewMonth, currentMonth) >= 0) items.push({ expense, amount: rest, paid: false, rest: true });
  }

  return items;
}

/**
 * Total actually paid *this* real-time month across every expense — the
 * only thing the Dashboard's salary progress bar should ever subtract. A
 * planned-but-unpaid expense never reduces "disponible".
 */
export function getPaidThisMonth(expenses: Expense[], payments: Payment[], currentMonth: MonthId): number {
  const key = monthKey(currentMonth);
  const activeIds = new Set(expenses.filter((e) => e.active).map((e) => e.id));
  const total = payments
    .filter((p) => activeIds.has(p.expenseId) && p.monthKey === key)
    .reduce((s, p) => s + p.amountPaid, 0);
  return round2(total);
}

/**
 * When something was last done to an expense in month `key`: paid (or part
 * of it) that month, or its amount changed that month. "" when nothing — its
 * creation doesn't count, nor a new name, account or category.
 */
export function expenseActionAt(expense: Expense, payments: Payment[], key: string): string {
  let last = "";
  for (const p of payments) {
    if (p.expenseId !== expense.id || p.amountPaid <= 0 || p.paidAt <= last) continue;
    // A credit's installments aren't tied to a month: the day they were paid is.
    if (p.monthKey === key || (p.monthKey == null && dayOf(p.paidAt).startsWith(key))) last = p.paidAt;
  }
  const changed = expense.amountChangedAt;
  return changed && dayOf(changed).startsWith(key) && changed > last ? changed : last;
}

/**
 * When an expense was last ticked paid for month `key` (else at all): orders
 * the paid ones, the last ticked on top. "" when never paid.
 */
export function lastPaidAt(expenseId: string, payments: Payment[], key: string): string {
  let month = "";
  let any = "";
  for (const p of payments) {
    if (p.expenseId !== expenseId || p.amountPaid <= 0) continue;
    if (p.paidAt > any) any = p.paidAt;
    if (p.monthKey === key && p.paidAt > month) month = p.paidAt;
  }
  return month || any;
}
