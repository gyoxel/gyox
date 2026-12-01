import { NextResponse, type NextRequest } from "next/server";
import { logActivity } from "@/lib/activity";
import { snapshotRows } from "@/lib/undo";
import { deleteIncome, getIncomeById, updateIncome } from "@/lib/repository";
import { getSavingsMoveOfIncome } from "@/lib/savings-repo";
import { getLoanOfIncome } from "@/lib/loans-repo";
import { incomeInputSchema } from "@/lib/validation";
import { withBalanceGuard } from "@/lib/balance-guard";

export const PATCH = withBalanceGuard(async function patch(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const parsed = incomeInputSchema.partial().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const undoBefore = await snapshotRows({ income: [id] });
  const income = await updateIncome(id, parsed.data);
  if (!income) return NextResponse.json({ error: "Revenu introuvable." }, { status: 404 });
  if (income) await logActivity({ kind: "income", action: "edit", name: income.name, amount: income.amount, detail: income.method, undo: { seed: { income: [id] }, before: undoBefore } });
  return NextResponse.json(income);
});

export const DELETE = withBalanceGuard(async function remove(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const income = await getIncomeById(id);
  if (income?.expenseId) return NextResponse.json({ error: "Ce revenu vient d'une dette : supprime la dette." }, { status: 409 });
  const [move, loan] = await Promise.all([getSavingsMoveOfIncome(id), getLoanOfIncome(id)]);
  if (move) return NextResponse.json({ error: "Ce revenu vient de l'épargne : supprime-le depuis l'épargne." }, { status: 409 });
  if (loan) return NextResponse.json({ error: "Cet argent prêté t'a été rendu : annule-le depuis « Argent prêté »." }, { status: 409 });
  const undoBefore = await snapshotRows({ income: [id] });
  const ok = await deleteIncome(id);
  if (!ok) return NextResponse.json({ error: "Revenu introuvable." }, { status: 404 });
  if (income) await logActivity({ kind: "income", action: "delete", name: income.name, amount: income.amount, detail: income.method, undo: { seed: { income: [id] }, before: undoBefore } });
  return NextResponse.json({ ok: true, gone: [`/incomes/${id}`] });
});
