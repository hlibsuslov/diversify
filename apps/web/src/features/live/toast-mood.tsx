import { OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { type Execution, TERMINAL_STATUSES } from "@diversify/shared";
import type { Mood } from "@diversify/shared/mascot";
import { Mascot } from "@/components/common/mascot";
import { workMood } from "@/features/activity/batch-mood";
import { tNow } from "@/lib/i18n";
import { runToast, sinceOwn } from "./own-actions";

/** The mascot in a pop-up about the engine, in place of the icon: it reacts once, then stands, or goes on while steps follow. Spread it into the pop-up's options. */
export const says = (mood: Mood, live: true | "once" = "once") => ({ icon: <Mascot mood={mood} live={live} className="-my-1 size-12" /> });

/** When a batch of a strategy was last told. */
const told = new Map<string, number>();

/**
 * Says that a strategy has begun to buy, and outlasts the pauses between the steps `follow` moves its mascot through. One run may start a batch
 * on each chain, so how each ended has a pop-up of its own (notify.tsx). What was told while the start was still being answered is not followed by it.
 */
export function saysStarted(strategyId: string, title: string): void {
  if (Date.now() - (told.get(strategyId) ?? -Infinity) <= sinceOwn(runToast(strategyId))) return;
  toast.success(title, { id: runToast(strategyId), duration: 15_000, description: tNow("strategies.list.followInActivity"), ...says("look", true) });
}

/** How a batch of the strategy ended is told now: the pop-up of its start has nothing left to say. */
export function endStarted(strategyId: string): void {
  told.set(strategyId, Date.now());
  toast.dismiss(runToast(strategyId));
}

/** Takes the mascot of that pop-up to the step a buy has reached. */
export function follow(ex: Execution): void {
  if (!ex.batchId || !ex.strategyId || TERMINAL_STATUSES.includes(ex.status)) return;
  const id = runToast(ex.strategyId);
  const shown = toast.getToasts().find((shown) => shown.id === id);
  if (shown && "title" in shown) toast(shown.title, { id, ...says(workMood(ex) ?? "wait", true) });
}

/** The title of such a pop-up when it is no good news: the tone keeps an icon of its own, so it reads without the mascot. */
export const toned = (tone: "warning" | "danger", title: string) => {
  const Icon = tone === "warning" ? TriangleAlertIcon : OctagonXIcon;
  return (
    <span className="flex items-start gap-1.5">
      <Icon aria-hidden="true" className={`mt-[0.2em] size-4 shrink-0 ${tone === "warning" ? "text-warning" : "text-danger"}`} />
      {title}
    </span>
  );
};
