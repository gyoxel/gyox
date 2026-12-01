import { NextResponse, type NextRequest } from "next/server";
import { logActivity } from "@/lib/activity";
import { rememberPerson } from "@/lib/people-repo";
import { createLoan, getAllLoans } from "@/lib/loans-repo";
import { loanInputSchema, toLoanInput } from "@/lib/loan-input";
import { withBalanceGuard } from "@/lib/balance-guard";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await getAllLoans());
}

export const POST = withBalanceGuard(async function post(req: NextRequest) {
  const parsed = loanInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const input = toLoanInput(parsed.data);
  if (typeof input === "string") return NextResponse.json({ error: input }, { status: 400 });
  if (input.person) await rememberPerson(input.person);
  const loan = await createLoan(input);
  await logActivity({ kind: "loan", action: "add", name: loan.name, amount: loan.amount, detail: loan.person, undo: { seed: { loan: [loan.id] } } });
  return NextResponse.json(loan, { status: 201 });
});
