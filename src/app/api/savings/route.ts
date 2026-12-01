import { NextResponse, type NextRequest } from "next/server";
import { logActivity } from "@/lib/activity";
import { z } from "zod";
import { getAllPayments } from "@/lib/repository";
import { createSavingsMove, getAllSavingsMoves } from "@/lib/savings-repo";
import { savingsBalance } from "@/lib/savings";
import { todayDateStr } from "@/lib/date";
import { formatMoney } from "@/lib/utils";
import { savingsSchema } from "@/lib/savings-input";
import { withBalanceGuard } from "@/lib/balance-guard";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await getAllSavingsMoves());
}

/** POST { kind: "in" | "out" | "existing", amount, method, note, monthly }:
 *  into (every month: `monthly`) / out of the savings, or savings already
 *  held (the Solde doesn't move). */
export const POST = withBalanceGuard(async function post(req: NextRequest) {
  const parsed = savingsSchema.extend({ kind: z.enum(["in", "out", "existing"]), monthly: z.boolean().default(false) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const { kind, amount, method, note, date, monthly } = parsed.data;
  if (kind === "out") {
    const [moves, payments] = await Promise.all([getAllSavingsMoves(), getAllPayments()]);
    const balance = savingsBalance(moves, payments);
    if (amount > balance + 1e-9) {
      return NextResponse.json({ error: `Il n'y a que ${formatMoney(balance)} dans l'épargne.` }, { status: 400 });
    }
  }
  const move = await createSavingsMove({
    kind,
    amount: Math.round(amount * 100) / 100,
    method,
    note,
    date: date ?? todayDateStr(),
    monthly: kind === "in" && monthly,
  });
  if (kind !== "existing") await logActivity({ kind: "savings", action: kind === "out" ? "take" : "add", name: note || "Épargne", amount, detail: method, undo: { seed: { savingsMove: [move.id] } } });
  return NextResponse.json(move, { status: 201 });
});
