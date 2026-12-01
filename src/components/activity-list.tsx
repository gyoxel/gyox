"use client";

import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { mutate } from "@/lib/use-refresh-data";
import { errorMessage } from "@/components/expense-editor";

import { ArrowCounterClockwise, Check, PencilSimple, Plus, Trash, type Icon } from "@phosphor-icons/react";
import { ACTIVITY_TITLES, type Activity, type ActivityAction } from "@/lib/activity-titles";
import { localName } from "@/lib/i18n";
import { formatDate, whenLabel } from "@/lib/i18n/dates";
import { useI18n } from "@/lib/i18n/client";
import { cn, formatMoney } from "@/lib/utils";
import { MethodLabel } from "@/components/method-icon";

const TIME_ZONE = "Africa/Casablanca";

/** How each kind of action looks: its icon and colour. */
const LOOK: Record<ActivityAction, { icon: Icon; tone: string }> = {
  add: { icon: Plus, tone: "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400" },
  take: { icon: Plus, tone: "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400" },
  payout: { icon: Check, tone: "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400" },
  pay: { icon: Check, tone: "bg-violet-50 text-violet-600 dark:bg-violet-950/50 dark:text-violet-300" },
  edit: { icon: PencilSimple, tone: "bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-300" },
  delete: { icon: Trash, tone: "bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-400" },
  unpay: { icon: ArrowCounterClockwise, tone: "bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-400" },
  stop: { icon: ArrowCounterClockwise, tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
  giveup: { icon: ArrowCounterClockwise, tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
  undo: { icon: ArrowCounterClockwise, tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
  skip: { icon: ArrowCounterClockwise, tone: "bg-sky-50 text-sky-600 dark:bg-sky-950/50 dark:text-sky-300" },
  unskip: { icon: ArrowCounterClockwise, tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
};

/** Historique's lines, by day: what was done, to what, when, how much. */
export function ActivityList({ activities, currency }: { activities: Activity[]; currency: string }) {
  const { lang, t } = useI18n();
  // The line swiped open (its « Annuler » showing): one at a time.
  const [openId, setOpenId] = useState<string | null>(null);
  if (activities.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-slate-200 px-4 py-8 text-center text-sm text-slate-400 dark:border-slate-700">
        {t("Rien encore : ce que tu fais dans l'app (ajouter, modifier, supprimer, payer…) s'affichera ici.")}
      </p>
    );
  }
  const now = new Date();
  const days: { title: string; items: Activity[] }[] = [];
  for (const a of activities) {
    const title = whenLabel(a.at, lang, t, now);
    if (days.at(-1)?.title !== title) days.push({ title, items: [] });
    days.at(-1)!.items.push(a);
  }
  return (
    <div className="flex flex-col gap-3">
      {activities.some((a) => a.canUndo) && <p className="-mt-1 px-1 text-xs text-slate-500 dark:text-slate-400">{t("Glisse une ligne vers la gauche pour l'annuler.")}</p>}
      {days.map((d) => (
        <section key={d.title} className="flex flex-col gap-1.5">
          <h2 className="px-1 text-xs font-medium text-slate-400">{d.title}</h2>
          <ul className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            {d.items.map((a) => (
              <ActivityRow key={a.id} activity={a} currency={currency} open={openId === a.id} onOpen={(o) => setOpenId(o ? a.id : null)} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** How far a line slides to show « Annuler ». */
const REVEAL = 104;

/**
 * One line of the Historique. One that can be taken back slides left under
 * the finger and shows « Annuler »: tapping it puts things back as they were
 * before (lib/undo.ts). One taken back shows « Annulé ».
 */
function ActivityRow({ activity: a, currency, open, onOpen }: { activity: Activity; currency: string; open: boolean; onOpen: (open: boolean) => void }) {
  const { lang, t } = useI18n();
  const [drag, setDrag] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();
  const start = useRef<{ x: number; y: number; base: number; horizontal: boolean | null } | null>(null);
  const look = LOOK[a.action] ?? LOOK.edit;
  const Glyph = look.icon;
  const title = ACTIVITY_TITLES[`${a.kind}:${a.action}`];
  const undone = a.undoneAt != null;
  const offset = drag ?? (open ? -REVEAL : 0);

  function undo() {
    startTransition(async () => {
      const res = await mutate({ method: "POST", path: `/api/activities/${a.id}/undo` });
      if (!res.ok) {
        toast.error(await errorMessage(res));
        return;
      }
      onOpen(false);
      toast.success(t("Annulé : « {what} » est revenu comme avant.", { what: `${title ? t(title) : a.action} · ${localName(a.name, t)}` }));
    });
  }

  return (
    <li className="relative overflow-hidden border-t border-slate-100 first:border-t-0 dark:border-slate-800">
      {a.canUndo && (
        <button
          type="button"
          onClick={undo}
          disabled={pending}
          aria-label={t("Annuler « {what} »", { what: `${title ? t(title) : a.action} · ${localName(a.name, t)}` })}
          tabIndex={open ? 0 : -1}
          className="absolute inset-y-0 right-0 flex items-center justify-center gap-1.5 bg-rose-600 text-sm font-semibold text-white disabled:opacity-70"
          style={{ width: REVEAL }}
        >
          <ArrowCounterClockwise weight="bold" className="h-4 w-4" />
          {pending ? t("…") : t("Annuler")}
        </button>
      )}
      <div
        className={cn(
          "relative flex touch-pan-y items-center gap-3 bg-white px-3 py-2.5 dark:bg-slate-900",
          drag == null && "transition-transform duration-200",
          undone && "opacity-60",
        )}
        style={{ transform: `translateX(${offset}px)` }}
        onPointerDown={(e) => {
          if (!a.canUndo) return;
          start.current = { x: e.clientX, y: e.clientY, base: open ? -REVEAL : 0, horizontal: null };
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s) return;
          const dx = e.clientX - s.x;
          const dy = e.clientY - s.y;
          if (s.horizontal == null) {
            if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
            s.horizontal = Math.abs(dx) > Math.abs(dy);
            if (s.horizontal) e.currentTarget.setPointerCapture(e.pointerId);
          }
          if (!s.horizontal) return;
          setDrag(Math.max(-REVEAL - 24, Math.min(0, s.base + dx)));
        }}
        onPointerUp={() => {
          const s = start.current;
          start.current = null;
          if (!s || !s.horizontal || drag == null) {
            setDrag(null);
            if (s && s.horizontal === null && open) onOpen(false);
            return;
          }
          onOpen(drag < -REVEAL / 2);
          setDrag(null);
        }}
        onPointerCancel={() => {
          start.current = null;
          setDrag(null);
        }}
      >
        <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl", look.tone)}>
          <Glyph weight="bold" className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-sm font-medium text-slate-900 dark:text-slate-100", undone && "line-through")}>
            {title ? t(title) : a.action} · {localName(a.name, t)}
          </span>
          <span className="flex items-center gap-1 text-[11px] tabular-nums text-slate-400">
            {formatDate(new Date(a.at), lang, { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit" })}
            {a.detail && (
              <>
                {" · "}
                {a.detail === "cash" || a.detail === "card" ? <MethodLabel method={a.detail} /> : <span className="truncate">{a.detail}</span>}
              </>
            )}
            {undone && (
              <span className="ml-1 rounded-full bg-slate-100 px-1.5 py-px text-[10px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">{t("Annulé")}</span>
            )}
          </span>
        </span>
        {a.amount != null && (
          <span className={cn("shrink-0 text-sm font-bold tabular-nums text-slate-900 dark:text-white", undone && "line-through")}>{formatMoney(a.amount, currency)}</span>
        )}
      </div>
    </li>
  );
}
