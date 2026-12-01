import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { applyUndo, type UndoData } from "@/lib/undo";
import { withBalanceGuard } from "@/lib/balance-guard";

type Params = { params: Promise<{ id: string }> };

/** POST: Historique → swipe → « Annuler » — takes the action back (lib/undo.ts). */
export const POST = withBalanceGuard(async function post(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const row = await prisma.activity.findFirst({ where: { id } });
  if (!row) return NextResponse.json({ error: "Introuvable." }, { status: 404 });
  if (row.undoneAt) return NextResponse.json({ error: "Déjà annulé." }, { status: 409 });
  if (!row.undo) return NextResponse.json({ error: "Cette action ne peut pas être annulée." }, { status: 400 });
  const result = await applyUndo(row.undo as unknown as UndoData);
  if (result === "changed") {
    return NextResponse.json({ error: "Ça a changé depuis : annule d'abord les actions plus récentes sur la même chose." }, { status: 409 });
  }
  await prisma.activity.updateMany({ where: { id }, data: { undoneAt: new Date().toISOString() } });
  return NextResponse.json({ ok: true });
});
