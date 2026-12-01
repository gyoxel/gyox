import { NextRequest, NextResponse } from "next/server";
import { getAllCategories } from "@/lib/repository";
import { logActivity } from "@/lib/activity";
import { prisma } from "@/lib/prisma";
import { snapshotRows } from "@/lib/undo";
import { deleteCategory, updateCategory } from "@/lib/repository";
import { categoryInputSchema } from "@/lib/validation";

interface Params {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const parsed = categoryInputSchema.partial().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const undoBefore = await snapshotRows({ category: [id] });
  const updated = await updateCategory(id, parsed.data);
  if (!updated) return NextResponse.json({ error: "Catégorie introuvable." }, { status: 404 });
  if (updated) await logActivity({ kind: "category", action: "edit", name: updated.name, undo: { seed: { category: [id] }, before: undoBefore } });
  return NextResponse.json(updated);
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { id } = await params;
  const before = (await getAllCategories()).find((c) => c.id === id);
  // Its expenses lose it (back without one): theirs come back with it.
  const seed = { category: [id], expense: (await prisma.expense.findMany({ where: { categoryId: id }, select: { id: true } })).map((e) => e.id) };
  const undoBefore = await snapshotRows(seed);
  const ok = await deleteCategory(id);
  if (!ok) return NextResponse.json({ error: "Catégorie introuvable." }, { status: 404 });
  if (before) await logActivity({ kind: "category", action: "delete", name: before.name, undo: { seed, before: undoBefore } });
  return NextResponse.json({ ok: true });
}
