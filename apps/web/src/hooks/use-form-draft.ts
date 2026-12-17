import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "@/hooks/use-session";
import {
  clearDraft,
  draftIdsIn,
  draftKey,
  draftScope,
  pruneDrafts,
  readDraft,
  stableJson,
  writeDraft,
  type DraftKind,
  type DraftRecord,
  type DraftStatus,
  type DraftStorage,
} from "@/lib/drafts";

export type { DraftStatus } from "@/lib/drafts";

/** This page load; a draft written by another tab has another id. */
const TAB = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
let pruned = false;

function storage(): DraftStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Drafts belong to the signed-in account and the environment (the mock UI keeps its own). */
export function useDraftScope(): string {
  const session = useSession();
  const env = import.meta.env.MODE === "mock" || import.meta.env.VITE_MOCK === "1" ? "mock" : "app";
  return draftScope(env, session.data?.address);
}

/** The draft to offer when a form opens (null when there is none, or it is damaged or expired). Read it once, in a state initializer. */
export function loadDraft<T>(scope: string, kind: DraftKind, id: string, sanitize: (raw: unknown) => T | null): DraftRecord<T> | null {
  const s = storage();
  if (!s) return null;
  if (!pruned) {
    pruned = true;
    pruneDrafts(s);
  }
  return readDraft(s, draftKey(scope, kind, id), sanitize);
}

/** Ids of one kind that have a draft in this browser, read when the caller re-renders (after an editor closes). */
export function draftIds(scope: string, kind: DraftKind): Set<string> {
  const s = storage();
  return s ? draftIdsIn(s, scope, kind) : new Set();
}

interface Options<T> {
  scope: string;
  kind: DraftKind;
  /** The entity's id, or "new". */
  id: string;
  /** Fingerprint of the saved version the form starts from. */
  base: string;
  values: T;
  /** The form differs from the saved version: keep a draft. Back to the saved version: the draft is deleted. */
  dirty: boolean;
  /** While an older draft waits for the person's decision, nothing is written or deleted. */
  paused?: boolean;
  /** The draft the form was filled from, if any. */
  restored?: DraftRecord<T> | null;
  delay?: number;
}

/**
 * Keeps a form's draft in localStorage while it differs from the saved version: written a moment after typing pauses, and at
 * once when the form closes or the page is hidden (not relying on unload alone). It never sends anything anywhere.
 */
export function useDraftAutosave<T>({ scope, kind, id, base, values, dirty, paused = false, restored = null, delay = 400 }: Options<T>) {
  const key = draftKey(scope, kind, id);
  const json = stableJson(values);
  const [status, setStatus] = useState<DraftStatus>(restored ? "saved" : "idle");
  const latest = useRef({ key, base, values });
  latest.current = { key, base, values };
  /** savedAt of the record this tab last read or wrote. */
  const seen = useRef(restored?.savedAt ?? 0);
  const pending = useRef<(() => void) | null>(null);
  const conflict = useRef(false);
  /** The values at the last clear(): the same values are not written back (Save just applied them). */
  const cleared = useRef<string | null>(null);

  const write = useCallback((force = false) => {
    pending.current = null;
    const s = storage();
    const { key: k, base: b, values: v } = latest.current;
    const savedAt = Math.max(Date.now(), seen.current + 1);
    const result = s ? writeDraft(s, k, { v: 1, base: b, savedAt, tab: TAB, values: v }, seen.current, force) : "failed";
    if (result === "saved") seen.current = savedAt;
    conflict.current = result === "conflict";
    setStatus(result);
  }, []);

  useEffect(() => {
    if (paused) return;
    if (!dirty) {
      pending.current = null;
      cleared.current = null;
      if (!conflict.current) {
        const s = storage();
        if (s) clearDraft(s, key);
        setStatus("idle");
      }
      return;
    }
    if (cleared.current === json || conflict.current) return;
    cleared.current = null;
    setStatus("saving");
    const run = () => write();
    pending.current = run;
    const timer = window.setTimeout(run, delay);
    return () => window.clearTimeout(timer);
  }, [key, json, dirty, paused, delay, write]);

  // Closing the form, leaving the page or hiding the tab writes what is waiting right away.
  useEffect(() => {
    const flush = () => pending.current?.();
    const onHidden = () => document.visibilityState === "hidden" && flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHidden);
      flush();
    };
  }, []);

  /** Delete the draft: after a successful Save, or when the person discards it. */
  const clear = useCallback(() => {
    pending.current = null;
    conflict.current = false;
    cleared.current = stableJson(latest.current.values);
    const s = storage();
    if (s) clearDraft(s, latest.current.key);
    seen.current = 0;
    setStatus("idle");
  }, []);

  /** Conflict: keep this tab's version, over the other tab's. */
  const keepMine = useCallback(() => write(true), [write]);

  /** Conflict: the other tab's draft, to fill the form with. */
  const takeOther = useCallback((sanitize: (raw: unknown) => T | null): DraftRecord<T> | null => {
    const s = storage();
    const other = s ? readDraft(s, latest.current.key, sanitize) : null;
    conflict.current = false;
    if (other) seen.current = other.savedAt;
    setStatus(other ? "saved" : "idle");
    return other;
  }, []);

  return { status, clear, keepMine, takeOther };
}
