import { useEffect, useRef, useState } from "react";
import { LivelyMascot } from "@/components/common/lively-mascot";
import { type Figure, onceMs } from "@/components/common/mascot-play";
import { play, useSecretOnPage } from "@/components/common/mascot-stage";
import { useAnswers } from "@/components/common/use-answers";
import { useFollows } from "@/components/common/use-follows";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useLocale } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";

/** The theme and the language apply at once, without a request. */
function useNodsAtLooks(): void {
  const { theme } = useTheme();
  const { locale } = useLocale();
  const looks = `${theme} ${locale}`;
  const before = useRef(looks);
  useEffect(() => {
    if (before.current !== looks) play("nod");
    before.current = looks;
  }, [looks]);
}

/**
 * The mascot beside a settings page's title. It does the page's mood once, then follows the mouse with its eyes while that moves, and reacts to
 * what you do on the page. It does not look while a secret is typed. Scrolled out of sight, the mark in the top bar reacts for it (mascot-stage.ts), so nothing has to cover the page.
 */
export function SettingsFigure({ mood }: { mood: Figure }) {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [done, setDone] = useState<Figure | null>(null);
  const arrived = done === mood;
  useEffect(() => {
    const id = setTimeout(() => setDone(mood), onceMs(mood));
    return () => clearTimeout(id);
  }, [mood]);
  const follows = useFollows(arrived && !still ? window : null);
  useAnswers();
  useNodsAtLooks();
  const secret = useSecretOnPage();
  return (
    <LivelyMascot
      leads
      mood={secret ? "shy" : follows ? "gaze" : mood}
      live={(secret || !arrived) && "once"}
      // The pointer and a press would open its eyes.
      {...(secret && { target: null })}
      className="-mt-10 -mr-1 -mb-2 size-20 max-md:-mt-12 max-md:size-16"
    />
  );
}
