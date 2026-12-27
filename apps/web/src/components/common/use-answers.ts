import { useEffect } from "react";
import { type Mutation, useQueryClient } from "@tanstack/react-query";
import { answerTo, wantedOf } from "./mascot-answers";
import type { Figure } from "./mascot-play";
import { play } from "./mascot-stage";

/**
 * It reacts to every request of the page that says how (`meta.answers`), when the server has answered. Only to one sent while this page was open:
 * an answer that comes after you have moved on belongs to the page before.
 */
export function useAnswers(): void {
  const mutations = useQueryClient().getMutationCache();
  useEffect(() => {
    const sent = new WeakMap<Mutation, Figure | null>();
    return mutations.subscribe((event) => {
      if (event.type !== "updated") return;
      const { mutation, action } = event;
      if (action.type === "pending") {
        sent.set(mutation, wantedOf(mutation.meta?.answers, mutation.state.variables));
      } else if (action.type === "success" || action.type === "error") {
        const mood = answerTo(sent.get(mutation) ?? null, action.type === "success" ? { ok: true } : { ok: false, error: action.error });
        if (mood) play(mood);
      }
    });
  }, [mutations]);
}
