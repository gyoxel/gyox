// Historique → swipe a line → « Annuler »: the rows an action touched, as
// they were before it and as it left them. Taking it back puts the « before »
// rows back (the « after » ones go) — but only while they're still as the
// action left them: something changed since (a later action), it's refused
// rather than overwriting that.
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/** The tables an action can touch, parents first (foreign keys). */
const TABLES = [
  "category",
  "incomeCategory",
  "person",
  "goal",
  "expense",
  "daret",
  "payment",
  "income",
  "goalDeposit",
  "savingsMove",
  "loan",
  "loanRepayment",
  "salaryAdvance",
  "walletOp",
] as const;
export type UndoTable = (typeof TABLES)[number];

type Row = Record<string, unknown> & { id: string };
/** Ids to start from, by table (what hangs on them is added: see collect). */
export type UndoSeed = Partial<Record<UndoTable, string[]>>;
/** Rows by table. */
export type UndoRows = Partial<Record<UndoTable, Row[]>>;
export interface UndoData {
  seed: UndoSeed;
  before: UndoRows;
  after: UndoRows;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const model = (t: UndoTable): any => (prisma as any)[t];

/**
 * The rows of `seed` and everything that hangs on them (what deleting them
 * would take along): an expense's payments, daret, money received (incomes),
 * savings move, goal deposit, loan; an income's savings move or repayment; a
 * loan's repayments and expense; a goal's deposits…
 */
export async function snapshotRows(seed: UndoSeed): Promise<UndoRows> {
  const ids = new Map<UndoTable, Set<string>>(TABLES.map((t) => [t, new Set(seed[t] ?? [])]));
  const rows = new Map<UndoTable, Map<string, Row>>(TABLES.map((t) => [t, new Map()]));
  const add = (t: UndoTable, list: Row[]) => {
    let grew = false;
    for (const r of list) {
      if (!rows.get(t)!.has(r.id)) {
        rows.get(t)!.set(r.id, r);
        grew = true;
      }
      ids.get(t)!.add(r.id);
    }
    return grew;
  };
  const link = (t: UndoTable, id: unknown) => {
    if (typeof id === "string" && id && !ids.get(t)!.has(id)) ids.get(t)!.add(id);
  };
  for (let round = 0; round < 6; round++) {
    let grew = false;
    // Rows by id, for every id known so far.
    for (const t of TABLES) {
      const missing = [...ids.get(t)!].filter((id) => !rows.get(t)!.has(id));
      if (missing.length > 0) grew = add(t, await model(t).findMany({ where: { id: { in: missing } } })) || grew;
    }
    // What hangs on them.
    const expenseIds = [...ids.get("expense")!];
    if (expenseIds.length > 0) {
      const where = { expenseId: { in: expenseIds } };
      for (const t of ["payment", "daret", "income", "goalDeposit", "savingsMove", "loan"] as const) grew = add(t, await model(t).findMany({ where })) || grew;
    }
    const incomeIds = [...ids.get("income")!];
    if (incomeIds.length > 0) {
      const where = { incomeId: { in: incomeIds } };
      for (const t of ["savingsMove", "loanRepayment"] as const) grew = add(t, await model(t).findMany({ where })) || grew;
    }
    const loanIds = [...ids.get("loan")!];
    if (loanIds.length > 0) grew = add("loanRepayment", await model("loanRepayment").findMany({ where: { loanId: { in: loanIds } } })) || grew;
    const goalIds = [...ids.get("goal")!];
    if (goalIds.length > 0) grew = add("goalDeposit", await model("goalDeposit").findMany({ where: { goalId: { in: goalIds } } })) || grew;
    // …and what they point to that goes with them.
    for (const r of rows.get("loan")!.values()) link("expense", r.expenseId);
    for (const r of rows.get("loanRepayment")!.values()) link("income", r.incomeId);
    for (const r of rows.get("savingsMove")!.values()) {
      link("expense", r.expenseId);
      link("income", r.incomeId);
      link("goalDeposit", r.goalDepositId);
    }
    for (const r of rows.get("goalDeposit")!.values()) link("expense", r.expenseId);
    for (const r of rows.get("daret")!.values()) link("expense", r.expenseId);
    const pending = TABLES.some((t) => [...ids.get(t)!].some((id) => !rows.get(t)!.has(id)));
    if (!grew && !pending) break;
  }
  const out: UndoRows = {};
  for (const t of TABLES) {
    const list = [...rows.get(t)!.values()].sort((a, b) => a.id.localeCompare(b.id));
    if (list.length > 0) out[t] = list;
  }
  return out;
}

const idsOf = (rows: UndoRows): UndoSeed => Object.fromEntries(Object.entries(rows).map(([t, list]) => [t, list!.map((r) => r.id)]));

function mergeSeeds(...seeds: UndoSeed[]): UndoSeed {
  const out: UndoSeed = {};
  for (const s of seeds) for (const [t, list] of Object.entries(s) as [UndoTable, string[]][]) out[t] = [...new Set([...(out[t] ?? []), ...list])];
  return out;
}

/** What an action left: its seed, and the rows it found before. */
export async function undoData(seed: UndoSeed, before: UndoRows = {}): Promise<UndoData> {
  return { seed, before, after: await snapshotRows(mergeSeeds(seed, idsOf(before))) };
}

/** The same rows (the database may store their fields in another order). */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}
const same = (a: UndoRows, b: UndoRows) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Json columns need Prisma's null. */
function forCreate(t: UndoTable, row: Row): Row {
  if (t === "expense" && row.monthAmounts == null) return { ...row, monthAmounts: Prisma.DbNull };
  return row;
}

/** Puts back what `data` found before its action. "changed": it was changed since. */
export async function applyUndo(data: UndoData): Promise<"ok" | "changed"> {
  const seed = mergeSeeds(data.seed, idsOf(data.before), idsOf(data.after));
  const now = await snapshotRows(seed);
  if (!same(now, data.after)) return "changed";
  // What the action left goes (children first)…
  for (const t of [...TABLES].reverse()) {
    const list = now[t];
    if (list?.length) await model(t).deleteMany({ where: { id: { in: list.map((r) => r.id) } } });
  }
  // …and what was there comes back (parents first).
  for (const t of TABLES) {
    const list = data.before[t];
    if (list?.length) await model(t).createMany({ data: list.map((r) => forCreate(t, r)) });
  }
  return "ok";
}
