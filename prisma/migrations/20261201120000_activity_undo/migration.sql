-- Historique: each line can be taken back (its rows before and after).
ALTER TABLE "activities" ADD COLUMN "undo" JSONB;
ALTER TABLE "activities" ADD COLUMN "undoneAt" TEXT;
