import { NextRequest, NextResponse } from "next/server";
import { logActivity } from "@/lib/activity";
import { snapshotRows } from "@/lib/undo";
import { z } from "zod";
import { todayMonth } from "@/lib/date";
import { getCreditRealState } from "@/lib/engine";
import { formatMoney } from "@/lib/utils";
import { deletePaymentPart, getExpenseById, getPaymentsForExpense, updatePaymentPart } from "@/lib/repository";
import { AMOUNT_LOCKED, amountLocked } from "@/lib/pay-expense";
import { withBalanceGuard } from "@/lib/balance-guard";

interface Params {
  params: Promise<{ id: string; paymentId: string }>;
}

const bodySchema = z.object({
  amount: z.number().positive().max(1e9),
  method: z.enum(["cash", "card"]),
});

/** Corrects one payment of a month (one part of it): { amount, method }. */
export const PATCH = withBalanceGuard(async function patch(req: NextRequest, { params }: Params) {
  const { id, paymentId } = await params;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Montant invalide." }, { status: 400 });
  const [expense, payments] = await Promise.all([getExpenseById(id), getPaymentsForExpense(id)]);
  const payment = payments.find((p) => p.id === paymentId);
  if (!expense || !payment) return NextResponse.json({ error: "Paiement introuvable." }, { status: 404 });

  const amount = Math.round(parsed.data.amount * 100) / 100;
  const more = Math.round((amount - payment.amountPaid) * 100) / 100;
  if (Math.abs(more) > 0.005 && (await amountLocked(id))) return NextResponse.json({ error: AMOUNT_LOCKED }, { status: 409 });
  if (expense.type === "credit" && more > 0.005) {
    const { remaining } = getCreditRealState(expense, payments, todayMonth());
    if (more > remaining + 0.005) {
      return NextResponse.json({ error: `Il ne reste que ${formatMoney(remaining)} sur cette dette.` }, { status: 400 });
    }
  }

  const undoBefore = await snapshotRows({ expense: [id] });
  const updated = await updatePaymentPart(id, paymentId, { amountPaid: amount, method: parsed.data.method });
  if (!updated) return NextResponse.json({ error: "Paiement introuvable." }, { status: 404 });
  await logActivity({ kind: "payment", action: "edit", name: expense.name, amount, detail: parsed.data.method, undo: { seed: { expense: [id] }, before: undoBefore } });
  return NextResponse.json(updated);
});

/** Removes one payment of a month (one part of it). */
export const DELETE = withBalanceGuard(async function remove(_req: NextRequest, { params }: Params) {
  const { id, paymentId } = await params;
  const [expense, payments] = await Promise.all([getExpenseById(id), getPaymentsForExpense(id)]);
  const part = payments.find((p) => p.id === paymentId);
  const undoBefore = await snapshotRows({ expense: [id] });
  const ok = await deletePaymentPart(id, paymentId);
  if (!ok) return NextResponse.json({ error: "Paiement introuvable." }, { status: 404 });
  if (expense) await logActivity({ kind: "payment", action: "unpay", name: expense.name, amount: part?.amountPaid ?? null, detail: part?.method ?? null, undo: { seed: { expense: [id] }, before: undoBefore } });
  return NextResponse.json({ ok: true });
});
