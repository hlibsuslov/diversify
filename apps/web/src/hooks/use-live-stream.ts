import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { CHAINS, formatUnits, NATIVE, type Deposit, type Settings, type StreamEvent } from "@diversify/shared";
import { tNow } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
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

function describeDeposit(d: Deposit): string {
  const decimals = d.asset === NATIVE ? CHAINS[d.chain].nativeDecimals : (d.decimals ?? 0);
  const symbol = d.asset === NATIVE ? CHAINS[d.chain].nativeSymbol : (d.symbol ?? tNow("home.recent.token"));
  return tNow("live.depositLine", { amount: formatUnits(d.amount, decimals), symbol, chain: CHAINS[d.chain].name });
}

function refreshAfterExecution(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: qk.executionsAll });
  void qc.invalidateQueries({ queryKey: qk.overview });
  void qc.invalidateQueries({ queryKey: qk.analyticsAll });
  void qc.invalidateQueries({ queryKey: qk.wallets });
}

/** Subscribes to the server event stream and keeps cached data fresh. Mount once inside the shell. */
export function useLiveStream() {
  const qc = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    const seenFailures = new Set<string>();
    const source = new EventSource("/api/stream");
    source.onopen = () => setStatus("open");
    source.onerror = () => {
      const closed = source.readyState === EventSource.CLOSED;
      setStatus(closed ? "closed" : "connecting");
      // Closed for good means the server refused it, most likely because the session ended while the page sat idle.
      if (closed) void qc.invalidateQueries({ queryKey: qk.session });
    };
    source.onmessage = (msg: MessageEvent<string>) => {
      let event: StreamEvent;
      try {
        event = JSON.parse(msg.data) as StreamEvent;
      } catch {
        return;
      }
      switch (event.type) {
        case "deposit": {
          void qc.invalidateQueries({ queryKey: qk.depositsAll });
          void qc.invalidateQueries({ queryKey: qk.activityFeedAll });
          void qc.invalidateQueries({ queryKey: qk.overview });
          void qc.invalidateQueries({ queryKey: qk.wallets });
          if (event.deposit.status !== "ignored") {
            toast.info(event.deposit.simulated ? tNow("live.simulatedDeposit") : tNow("live.depositDetected"), {
              description: describeDeposit(event.deposit),
              action: { label: tNow("live.view"), onClick: () => void navigate("/activity") },
            });
          }
          break;
        }
        case "execution": {
          refreshAfterExecution(qc);
          const ex = event.execution;
          const key = `${ex.id}:${ex.attempts}`;
          if (ex.status === "failed" && !seenFailures.has(key)) {
            seenFailures.add(key);
            toast.error(tNow("live.executionFailed"), {
              description: serverText(ex.error) ?? tNow("live.seeActivity"),
              action: { label: tNow("live.view"), onClick: () => void navigate("/activity?type=failed") },
            });
          }
          break;
        }
        case "event":
          void qc.invalidateQueries({ queryKey: qk.eventsAll });
          if (/^(books|operation|reconcile|bridge)\./.test(event.event.type)) void qc.invalidateQueries({ queryKey: qk.books });
          break;
        case "state": {
          const prev = qc.getQueryData<Settings>(qk.settings);
          qc.setQueryData<Settings>(qk.settings, (old) => (old ? { ...old, tradingMode: event.tradingMode, killSwitch: event.killSwitch } : old));
          void qc.invalidateQueries({ queryKey: qk.overview });
          if (prev && prev.killSwitch !== event.killSwitch) {
            if (event.killSwitch) toast.warning(tNow("killSwitch.bannerTitle"), { description: tNow("live.heldUntilResume") });
            else toast.success(tNow("live.resumed"));
          }
          break;
        }
      }
    };
    return () => {
      source.close();
      setStatus("connecting");
    };
  }, [qc, navigate]);
}
