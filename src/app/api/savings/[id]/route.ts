import { NextResponse, type NextRequest } from "next/server";
import { logActivity } from "@/lib/activity";
import { snapshotRows } from "@/lib/undo";
import { getAllPayments } from "@/lib/repository";
import { deleteSavingsMove, getAllSavingsMoves, getSavingsMove, updateSavingsMove } from "@/lib/savings-repo";
import { savingsBalance } from "@/lib/savings";
import { savingsSchema } from "@/lib/savings-input";
import { formatMoney } from "@/lib/utils";
import { withBalanceGuard } from "@/lib/balance-guard";

type Params = { params: Promise<{ id: string }> };

const FROM_GOAL = "Ce versement à un objectif se change depuis l'objectif.";

/** PATCH { amount, method, note, date }: edits a move (its expense / income follows). */
export const PATCH = withBalanceGuard(async function patch(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const parsed = savingsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const move = await getSavingsMove(id);
  if (!move) return NextResponse.json({ error: "Opération introuvable." }, { status: 404 });
  if (move.kind === "goal") return NextResponse.json({ error: FROM_GOAL }, { status: 409 });
  const amount = Math.round(parsed.data.amount * 100) / 100;
  if (move.kind === "out" && amount > move.amount) {
    // Taking more out: the savings must hold it.
    const [moves, payments] = await Promise.all([getAllSavingsMoves(), getAllPayments()]);
    const available = savingsBalance(moves, payments) + move.amount;
    if (amount > available + 1e-9) {
      return NextResponse.json({ error: `Il n'y a que ${formatMoney(available)} dans l'épargne.` }, { status: 400 });
    }
  }
  const undoBefore = await snapshotRows({ savingsMove: [id] });
  const updated = await updateSavingsMove(id, { amount, method: parsed.data.method, note: parsed.data.note, date: parsed.data.date ?? move.date });
  await logActivity({ kind: "savings", action: "edit", name: parsed.data.note || "Épargne", amount, detail: parsed.data.method, undo: { seed: { savingsMove: [id] }, before: undoBefore } });
  return NextResponse.json(updated);
});

export const DELETE = withBalanceGuard(async function remove(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  if ((await getSavingsMove(id))?.kind === "goal") return NextResponse.json({ error: FROM_GOAL }, { status: 409 });
  const before = await getSavingsMove(id);
  const deleteBefore = await snapshotRows({ savingsMove: [id] });
  const gone = await deleteSavingsMove(id);
  if (!gone) return NextResponse.json({ error: "Opération introuvable." }, { status: 404 });
  if (before) await logActivity({ kind: "savings", action: "delete", name: before.note || "Épargne", amount: before.amount, detail: before.method, undo: { seed: { savingsMove: [id] }, before: deleteBefore } });
  return NextResponse.json({ ok: true, gone });
});
