import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { LivelyMascot } from "@/components/common/lively-mascot";
import { FILMS } from "@/components/common/mascot-films";
import { lengthOf } from "@/components/common/mascot-play";
import { engineMood } from "@/features/live/engine-mood";
import { react, reacted, useEngineNews } from "@/features/live/engine-news";
import { moveNews } from "@/features/live/toast-model";
import { transferPhase } from "@/features/activity/transfer-model";
import { isLaneProposal, useBridgeOps } from "@/hooks/use-bridges";
import { useOverview } from "@/hooks/use-overview";
import { useSettings } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { useMascotPace } from "@/lib/mascot-pace";
import { usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { useThoughts } from "./use-thoughts";

/** How long the end of a reaction that has one is held before it goes back to how things stand. */
const HOLD_MS = 3_000;

/** The last answer was an error, also while it is asked for again. */
const failed = (q: { isError: boolean; data: unknown; errorUpdateCount: number }) => q.isError || (q.data === undefined && q.errorUpdateCount > 0);

function useEngineMood() {
  const { step, reaction, lost } = useEngineNews();
  const settings = useSettings();
  const overview = useOverview({ poll: false });
  const moves = useBridgeOps().data ?? [];
  const { vault, counts } = overview.data ?? {};

  useEffect(() => {
    if (!reaction) return;
    const id = setTimeout(reacted, lengthOf(reaction.mood) + (FILMS[reaction.mood].loop ? 0 : HOLD_MS));
    return () => clearTimeout(id);
  }, [reaction]);

  return engineMood({
    lost: lost || failed(settings) || failed(overview),
    stopped: settings.data?.killSwitch ?? false,
    locked: Boolean(vault?.initialized && !vault.unlocked),
    reaction: reaction?.mood ?? null,
    needsYou: moves.some((op) => isLaneProposal(op) || moveNews(op) === "needsYou"),
    step,
    waits: (counts?.inFlight ?? 0) > 0 || moves.some((op) => op.mode !== "paper" && transferPhase(op) === "moving"),
  });
}

/** The amounts were hidden just now: it covers its eyes, too. */
function useHides() {
  const [hidden] = usePrivacy();
  const before = useRef(hidden);
  useEffect(() => {
    if (hidden && !before.current) react("shy");
    before.current = hidden;
  }, [hidden]);
}

/**
 * The mark: the mascot, as the engine is right now, and the way home. While the engine is calm it passes the time, and now and then a thought of its
 * stands under the word (use-thoughts.ts), in the room the bar has left there: nothing moves for it but the word itself.
 */
export function EngineMascot() {
  const t = useT();
  const { mood, says, still } = useEngineMood();
  const calm = mood === "rest";
  const pace = useMascotPace();
  const [link, setLink] = useState<HTMLElement | null>(null);
  const room = useRef<HTMLParagraphElement>(null);
  const { text, ask } = useThoughts(calm && pace === "lively", room);
  useHides();
  return (
    <div className="@container relative flex min-w-0 items-center self-stretch">
      <Link
        ref={setLink}
        to="/"
        aria-label={t("shell.homeLabel")}
        title={says ? t(says) : undefined}
        onClick={ask}
        className="-ml-2 flex items-center gap-1.5 rounded-lg px-2 py-1.5 outline-none focus-visible:bg-foreground/10"
      >
        <LivelyMascot mood={!calm ? mood : text ? "think" : "vibe"} live={!still && "once"} target={link} className="-my-2 -ml-1 size-13" />
        {/* Between a phone and a laptop the tabs need the room. */}
        <span className="-translate-y-(--lift,0px) text-[19px] font-semibold tracking-tight transition-transform duration-300 ease-out motion-reduce:transition-none md:max-lg:hidden">
          Diversify
        </span>
      </Link>
      <ThoughtLine text={text} room={room} />
    </div>
  );
}

/** Decoration, so it is hidden from a screen reader and takes no click. A phone and a
 * bar full of tabs have no room for it: it has no width there, and nothing is thought (use-thoughts.ts). */
function ThoughtLine({ text, room }: { text: string | null; room: RefObject<HTMLParagraphElement | null> }) {
  // What it goes out with.
  const [last, setLast] = useState(text);
  if (text !== null && text !== last) setLast(text);
  useLayoutEffect(() => {
    const line = room.current;
    line?.parentElement?.style.setProperty("--lift", `${text === null ? 0 : line.offsetHeight / 2}px`);
  }, [text, room]);
  return (
    <p
      ref={room}
      aria-hidden="true"
      data-thought={text === null ? undefined : ""}
      className={cn(
        "pointer-events-none absolute top-1/2 right-0 left-13.5 hidden translate-y-[calc(0.7rem-50%)] text-[11px]/[13px] text-balance text-muted-foreground transition-opacity duration-300 select-none motion-reduce:transition-none",
        "md:max-lg:-translate-y-1/2 md:max-lg:@min-[160px]:block lg:@min-[180px]:block",
        text === null && "opacity-0",
      )}
    >
      {last}
    </p>
  );
}
