/** The pop-ups themselves: an operation has one, updated in place; what is said once is not said again by a reload or another tab. */
import type { QueryClient } from "@tanstack/react-query";
import type { NavigateFunction } from "react-router";
import { toast } from "sonner";
import {
  CHAINS,
  ERROR_FIX_PATH,
  errorCodeInfo,
  errorCodeOf,
  NATIVE,
  type ActivityTrace,
  type BridgeOp,
  type ChainKey,
  type Deposit,
  type Execution,
  type Strategy,
  type Token,
  type Wallet,
} from "@diversify/shared";
import { errorCodeText } from "@/features/help/error-code-text";
import { chainShortName } from "@/features/wallets/chain-names";
import { api } from "@/lib/api";
import { formatMoveCost, formatUsd } from "@/lib/format";
import { getLocale, tNow } from "@/lib/i18n";
import { qk } from "@/lib/query-keys";
import { moveCost } from "@/features/activity/move-model";
import { wasOwn } from "./own-actions";
import { batchOutcome, claim, Group, groupLine, moveNews, paysInto, toastAmount } from "./toast-model";

/** Long enough to read two lines without hurry. */
export const INFO_MS = 8_000;
export const ERROR_MS = 15_000;
const GROUP_MS = 10_000;
/** The legs of a batch finish one after another: it is read once they have had time to. */
const BATCH_SETTLE_MS = 2_000;
/** A hidden tab lets a visible one speak first. */
const HIDDEN_DELAY_MS = 1_500;

/** True when this tab is the one to say `key`. */
export async function mine(key: string): Promise<boolean> {
  if (document.visibilityState === "hidden") await new Promise((r) => setTimeout(r, HIDDEN_DELAY_MS));
  return claim(window.localStorage, key, Date.now());
}

/** An error interrupts a screen reader; everything else waits its turn (the toaster's own live region). */
export const urgent = (text: string) => <span role="alert">{text}</span>;

async function assetMeta(qc: QueryClient, chain: ChainKey, asset: string): Promise<{ symbol: string; decimals: number } | null> {
  if (asset === NATIVE) return { symbol: CHAINS[chain].nativeSymbol, decimals: CHAINS[chain].nativeDecimals };
  return qc.ensureQueryData({ queryKey: qk.token(chain, asset), queryFn: () => api.get<Token>(`/tokens/${chain}/${asset}`), retry: false }).catch(() => null);
}

const strategiesOf = (qc: QueryClient) => qc.ensureQueryData({ queryKey: qk.strategies, queryFn: () => api.get<Strategy[]>("/strategies") }).catch(() => []);
const walletsOf = (qc: QueryClient) => qc.ensureQueryData({ queryKey: qk.wallets, queryFn: () => api.get<Wallet[]>("/wallets") }).catch(() => []);

/** Looking is optional, so its button is the quiet one (sonner's cancel slot); a filled one is left for what the owner must do. */
const viewButton = (href: string, navigate: NavigateFunction) => ({ cancel: { label: tNow("live.view"), onClick: () => void navigate(href) } });

/** The catalog's words for a failure, and the way to where it is fixed, or else to the entry itself. */
function failure(code: string | null, href: string, navigate: NavigateFunction) {
  const info = errorCodeInfo(code);
  const fix = info.fixIn;
  return {
    title: errorCodeText(info.code, getLocale()).title,
    button: fix ? { action: { label: tNow(`help.errors.fixIn.${fix}`), onClick: () => void navigate(ERROR_FIX_PATH[fix]) } } : viewButton(href, navigate),
  };
}

export function createNotifier(qc: QueryClient, navigate: NavigateFunction) {
  const deposits = new Group<{ d: Deposit; strategy: string | null }>("deposit", GROUP_MS);
  const failures = new Group<Execution>("failure", GROUP_MS);
  const batches = new Map<string, number>();
  const view = (href: string) => viewButton(href, navigate);

  async function deposit(d: Deposit) {
    // The strategy's own money from its other chain is news of a move, never of a deposit.
    if (d.lane || d.status !== "confirmed" || (d.simulated && wasOwn("simulate"))) return;
    if (!(await mine(`d:${d.id}`))) return;
    const strategy = paysInto(d, await strategiesOf(qc));
    const { id, items } = deposits.add({ d, strategy }, Date.now());
    if (items.length > 1) {
      const known = items.every((i) => i.d.usdValue !== null);
      toast.info(tNow("live.deposits", { count: items.length }), {
        id,
        duration: INFO_MS,
        description: groupLine([
          known ? formatUsd(items.reduce((n, i) => n + (i.d.usdValue ?? 0), 0)) : null,
          [...new Set(items.map((i) => chainShortName(i.d.chain)))].join(", "),
        ]),
        ...view("/activity?type=deposit"),
      });
      return;
    }
    const native = d.asset === NATIVE ? CHAINS[d.chain] : null;
    const amount = toastAmount(d.amount, native ? native.nativeDecimals : d.decimals, native ? native.nativeSymbol : d.symbol);
    toast.info(tNow(d.simulated ? "live.simulatedDeposit" : "live.depositDetected"), {
      id,
      duration: INFO_MS,
      description: amount
        ? groupLine([`+${amount}`, d.usdValue !== null ? formatUsd(d.usdValue) : null, chainShortName(d.chain), strategy])
        : groupLine([tNow("live.depositUnknown", { chain: chainShortName(d.chain) }), strategy]),
      ...view(`/activity?type=deposit&open=${d.id}`),
    });
  }

  /** One pop-up for a batch, once everything it started is over. `ref` is the batch or one of its buys. */
  async function batch(ref: string) {
    const trace = await api.get<ActivityTrace>(`/activity/trace/${encodeURIComponent(ref)}`).catch(() => null);
    const out = trace && batchOutcome(trace);
    if (!trace || !out) return;
    const b = trace.batch;
    if (!(await mine(`b:${b.id}:${out.kind}`))) return;
    const symbols = await Promise.all(out.assets.map(async (a) => (await assetMeta(qc, trace.legs[0]!.execution.chain, a))?.symbol ?? null));
    const bought =
      out.assets.length === 1 && symbols[0] ? tNow("activity.row.bought", { symbol: symbols[0] }) : tNow("live.boughtAssets", { count: out.assets.length });
    const facts = groupLine([
      out.usd !== null ? formatUsd(out.usd) : null,
      b.strategyName,
      b.simulated || trace.legs[0]?.execution.mode === "paper" ? tNow("activity.paper") : null,
    ]);
    const href = `/activity?open=${b.id}`;
    if (out.kind === "bought") {
      toast.success(bought, { id: `batch:${b.id}`, duration: INFO_MS, description: facts, ...view(href) });
      return;
    }
    const f = failure(out.failed?.code ?? null, href, navigate);
    toast.error(f.title, {
      id: `batch:${b.id}`,
      duration: ERROR_MS,
      description: urgent(groupLine([tNow("activity.progress.bought", { bought: out.assets.length, total: out.total }), b.strategyName])),
      ...f.button,
    });
  }

  async function single(ex: Execution) {
    if (ex.status !== "failed" || !(await mine(`x:${ex.id}:${ex.attempts}`))) return;
    const { id, items } = failures.add(ex, Date.now());
    if (items.length > 1) {
      toast.error(tNow("live.failures", { count: items.length }), {
        id,
        duration: ERROR_MS,
        description: urgent(tNow("live.seeActivity")),
        ...view("/activity?type=failed"),
      });
      return;
    }
    const code = ex.dvfCode !== undefined ? ex.dvfCode : errorCodeOf(ex.error, ex.errorCode);
    const f = failure(code, `/activity?open=${ex.id}`, navigate);
    const wallet = (await walletsOf(qc)).find((w) => w.id === ex.walletId)?.label;
    toast.error(f.title, {
      id,
      duration: ERROR_MS,
      description: urgent(groupLine([tNow(`status.kind.${ex.kind}`), chainShortName(ex.chain), wallet])),
      ...f.button,
    });
  }

  function execution(ex: Execution) {
    // A buy of a batch (or the transfer after one) speaks through its batch.
    const ref = ex.batchId ?? ex.parentId;
    if (!ref) return void single(ex);
    if (ex.status !== "confirmed" && ex.status !== "failed") return;
    window.clearTimeout(batches.get(ref));
    batches.set(
      ref,
      window.setTimeout(() => {
        batches.delete(ref);
        void batch(ref);
      }, BATCH_SETTLE_MS),
    );
  }

  /** Where a move's money is. What waits for approval is the shell's own, from the list (live-notifications.tsx). */
  async function move(op: BridgeOp) {
    const news = moveNews(op);
    if (!news || news === "waits" || wasOwn(`move:${op.id}`)) return;
    if (!(await mine(`m:${op.id}:${news}`))) return;
    const back = news === "returned";
    const chain = back ? op.sourceChain : op.destChain;
    const [src, dst] = await Promise.all([assetMeta(qc, op.sourceChain, op.sourceAsset), assetMeta(qc, op.destChain, op.destAsset)]);
    const strategy = (await strategiesOf(qc)).find((s) => s.id === op.strategyId)?.name;
    const route = `${chainShortName(op.sourceChain)} → ${chainShortName(op.destChain)}`;
    const href = `/activity?open=${op.id}`;
    const id = `move:${op.id}`;
    if (news === "arrived" || back) {
      const meta = back ? src : dst;
      const amount = op.receivedAmount ? toastAmount(op.receivedAmount, meta?.decimals, meta?.symbol) : null;
      const cost = src && dst && !back ? moveCost({ op, outcome: "arrived" }, src.decimals, dst.decimals) : null;
      const title = amount
        ? tNow(back ? "live.moveBack" : "live.moveArrived", { amount, chain: chainShortName(chain) })
        : tNow(back ? "live.moveBackUnknown" : "live.moveArrivedUnknown", { chain: chainShortName(chain) });
      (back ? toast.info : toast.success)(title, {
        id,
        duration: INFO_MS,
        description: groupLine([route, cost ? tNow("activity.move.cost", { cost: formatMoveCost(cost.usd) }) : null]),
        ...view(href),
      });
      return;
    }
    if (news === "retrying") {
      toast.info(tNow("activity.move.state.retrying"), { id, duration: INFO_MS, description: groupLine([route, strategy]), ...view(href) });
      return;
    }
    const code = op.dvfCode ?? null;
    const f = failure(code, href, navigate);
    toast.error(news === "needsYou" ? tNow("live.moveNeedsYou") : f.title, {
      id,
      duration: news === "needsYou" ? Infinity : ERROR_MS,
      description: urgent(groupLine([route, strategy])),
      ...(news === "needsYou" ? view(href) : f.button),
    });
  }

  return {
    deposit: (d: Deposit) => void deposit(d),
    execution,
    move: (op: BridgeOp) => void move(op),
    stop: () => batches.forEach((t) => window.clearTimeout(t)),
  };
}
