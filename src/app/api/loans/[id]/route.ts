import { NextResponse, type NextRequest } from "next/server";
import { logActivity } from "@/lib/activity";
import { snapshotRows } from "@/lib/undo";
import { rememberPerson } from "@/lib/people-repo";
import { deleteLoan, getLoan, updateLoan } from "@/lib/loans-repo";
import { loanInputSchema, toLoanInput } from "@/lib/loan-input";
import { withBalanceGuard } from "@/lib/balance-guard";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const loan = await getLoan((await params).id);
  if (!loan) return NextResponse.json({ error: "Introuvable." }, { status: 404 });
  return NextResponse.json(loan);
}

export const PATCH = withBalanceGuard(async function patch(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const parsed = loanInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const input = toLoanInput(parsed.data);
  if (typeof input === "string") return NextResponse.json({ error: input }, { status: 400 });
  const loan = await getLoan(id);
  if (!loan) return NextResponse.json({ error: "Introuvable." }, { status: 404 });
  const lastReceived = Math.max(0, ...loan.repayments.map((r) => r.slot));
  if (input.months < lastReceived) {
    return NextResponse.json(
      { error: `Déjà ${lastReceived} remboursements reçus : le plan doit en garder au moins autant.` },
      { status: 400 },
    );
  }
  if (input.person) await rememberPerson(input.person);
  const undoBefore = await snapshotRows({ loan: [id] });
  const updated = await updateLoan(id, input);
  if (updated) await logActivity({ kind: "loan", action: "edit", name: updated.name, amount: updated.amount, detail: updated.person, undo: { seed: { loan: [id] }, before: undoBefore } });
  return NextResponse.json(updated);
});

export const DELETE = withBalanceGuard(async function remove(_req: NextRequest, { params }: Params) {
  const before = await getLoan((await params).id);
  const undoBefore = await snapshotRows({ loan: [(await params).id] });
  const gone = await deleteLoan((await params).id);
  if (!gone) return NextResponse.json({ error: "Introuvable." }, { status: 404 });
  if (before) await logActivity({ kind: "loan", action: "delete", name: before.name, amount: before.amount, detail: before.person, undo: { seed: { loan: [(await params).id] }, before: undoBefore } });
  return NextResponse.json({ ok: true, gone });
});
