import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import type { Settings, StreamEvent } from "@diversify/shared";
import { createNotifier } from "@/features/live/notify";
import { wasOwn } from "@/features/live/own-actions";
import { AFTER_DEPOSIT, AFTER_EXECUTION, AFTER_GAP, AFTER_MOVE, createRefresher } from "@/features/live/refresh";
import { keepStreamOpen } from "@/features/live/stream";
import { tNow } from "@/lib/i18n";
import { qk } from "@/lib/query-keys";

export type StreamStatus = "connecting" | "open" | "closed";

let status: StreamStatus = "connecting";
const listeners = new Set<() => void>();
function setStatus(next: StreamStatus) {
  if (status === next) return;
  status = next;
  listeners.forEach((l) => l());
}

export function useStreamStatus(): StreamStatus {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => status,
  );
}

/** Subscribes to the server event stream and keeps cached data fresh. Mount once inside the shell. */
export function useLiveStream() {
  const qc = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    const notify = createNotifier(qc, navigate);
    const { refresh, stop } = createRefresher(qc);
    const onMessage = (data: string) => {
      let event: StreamEvent;
      try {
        event = JSON.parse(data) as StreamEvent;
      } catch {
        return;
      }
      switch (event.type) {
        case "deposit":
          refresh(AFTER_DEPOSIT);
          notify.deposit(event.deposit);
          break;
        case "execution":
          refresh(AFTER_EXECUTION);
          notify.execution(event.execution);
          break;
        case "move":
          refresh(AFTER_MOVE);
          notify.move(event.move);
          break;
        case "event":
          refresh([{ queryKey: qk.eventsAll }, ...(/^(books|operation|reconcile|bridge)\./.test(event.event.type) ? [{ queryKey: qk.books }] : [])]);
          break;
        case "state": {
          const prev = qc.getQueryData<Settings>(qk.settings);
          qc.setQueryData<Settings>(qk.settings, (old) => (old ? { ...old, tradingMode: event.tradingMode, killSwitch: event.killSwitch } : old));
          refresh([{ queryKey: qk.overview }]);
          if (prev && prev.killSwitch !== event.killSwitch && !wasOwn("kill")) {
            if (event.killSwitch) toast.warning(tNow("killSwitch.bannerTitle"), { description: tNow("live.heldUntilResume") });
            else toast.success(tNow("live.resumed"));
          }
          break;
        }
      }
    };
    const close = keepStreamOpen({
      open: (again) => {
        setStatus("open");
        if (!again) return;
        refresh(AFTER_GAP);
        // What failed to load while the server was away stays failed until it is asked for again.
        void qc.invalidateQueries({ predicate: (q) => q.state.status === "error" });
      },
      down: (refused) => {
        setStatus(refused ? "closed" : "connecting");
        // The server refused it, most likely because the session ended while the page sat idle.
        if (refused) void qc.invalidateQueries({ queryKey: qk.session });
      },
      message: onMessage,
    });
    return () => {
      close();
      stop();
      notify.stop();
      setStatus("connecting");
    };
  }, [qc, navigate]);
}
