import { CHAINS, formatUnits, NATIVE, type Basket, type Deposit, type Execution, type Strategy, type Wallet } from "@diversify/shared";
import { safeText, scheduleText, usd, type DepositAddressReport } from "../../format.ts";
import type { AssetResolver } from "../../toolkit.ts";
import type { Command } from "../owner-commands.ts";
import type { ToolResult } from "../perform.ts";
import { cut, pad, width, wrap, type Theme } from "./text.ts";

export interface Column<R> {
  head: string;
  of: (row: R) => string;
  right?: boolean;
  /** Left out first where the window is narrow: the lower, the sooner. Never, when not given. */
  keep?: number;
  /** May be cut to this many columns before another column is left out. */
  min?: number;
}

/** Rows under quiet headings. A narrow window loses whole columns, never the end of a number. */
export function table<R>(t: Theme, rows: readonly R[], columns: readonly Column<R>[], room: number): string[] {
  const GAP = 2;
  let shown = columns.map((c) => {
    const cells = rows.map((r) => c.of(r));
    return { ...c, cells, size: Math.max(width(c.head), ...cells.map(width)) };
  });
  const total = () => shown.reduce((n, c) => n + c.size, 0) + GAP * (shown.length - 1);
  while (total() > room) {
    const soft = shown.filter((c) => c.min !== undefined && c.size > c.min).sort((a, b) => b.size - a.size)[0];
    if (soft) {
      soft.size = Math.max(soft.min!, soft.size - (total() - room));
      continue;
    }
    const least = shown.filter((c) => c.keep !== undefined).sort((a, b) => a.keep! - b.keep!)[0];
    if (!least) break;
    shown = shown.filter((c) => c !== least);
  }
  const cell = (s: string, c: (typeof shown)[number]) => {
    const text = cut(s, c.size);
    return c.right ? " ".repeat(Math.max(0, c.size - width(text))) + text : pad(text, c.size);
  };
  const line = (of: (c: (typeof shown)[number]) => string) =>
    shown
      .map((c) => cell(of(c), c))
      .join(" ".repeat(GAP))
      .trimEnd();
  return [t.dim(line((c) => c.head)), ...rows.map((_, i) => line((c) => c.cells[i]!))];
}

/** This computer's time: "14:05" today, "23 Dec 14:05" before. */
export function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return safeText(iso, 24);
  const clock = d.toTimeString().slice(0, 5);
  return d.toDateString() === now.toDateString()
    ? clock
    : `${d.getDate()} ${d.toLocaleString("en", { month: "short" })}${d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`} ${clock}`;
}

const KIND: Record<Execution["kind"], string> = {
  auto_buy: "buy",
  manual_buy: "buy now",
  forward: "send on",
  withdraw: "send",
  gas_topup: "gas",
  close_accounts: "close",
};
const mark = (t: Theme, e: Execution): string =>
  e.status === "confirmed" ? t.good("✓") : e.status === "failed" ? t.bad("✗") : ["skipped", "cancelled"].includes(e.status) ? t.dim("–") : t.accent("◌");
const short = (a: string): string => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

type Place = Pick<DepositAddressReport["notInvested"][number], "chain" | "address" | "gas">;

/** Where to send money: every network's address under its strategy, whole on any window, and only what a person has to do beside it. */
function addressesView(t: Theme, r: DepositAddressReport, room: number): string[] {
  const place = (p: Place, note = ""): string[] => {
    const gas = p.gas?.low ? t.warn(p.gas.recommendedTopUp === "0" ? "low on gas" : `gas: send ${p.gas.recommendedTopUpFormatted} ${p.gas.symbol}`) : "";
    const said = [note && t.dim(note), gas].filter(Boolean).join(t.dim(" · "));
    const line = `  ${pad(p.chain, 9)} ${safeText(p.address, 100)}`;
    if (width(line) + 2 + width(said) <= room) return [said ? `${line}  ${said}` : line];
    const address = width(line) <= room ? [line] : [`  ${p.chain}`, ...wrap(safeText(p.address, 100), room - 4).map((l) => `    ${l}`)];
    return [...address, ...(said ? wrap(said, room - 4).map((l) => `    ${l}`) : [])];
  };
  const blocks = r.strategies.map((s) => [
    ...wrap(
      `${s.invested ? t.good("●") : t.dim("○")} ${t.bold(safeText(s.name, 40))}${s.invested ? "" : ` ${t.warn("off: money sent here is not invested")}`}`,
      room,
    ),
    ...place(s),
    ...s.otherAddresses.flatMap((o) => place(o, o.buysHere ? "" : "deposits only")),
    // The reason in brackets is for a model.
    ...wrap(t.dim(s.paysWith.replace(/ \([^)]*\)$/, "")), room - 2).map((l) => `  ${l}`),
  ]);
  const idle = r.notInvested.flatMap((w) => place(w, safeText(w.label, 40)));
  if (idle.length > 0) blocks.push([...wrap(t.warn("No strategy: money sent here is not invested"), room), ...idle]);
  return blocks.length === 0 ? ["No deposit address yet."] : blocks.flatMap((b, i) => (i > 0 ? ["", ...b] : b));
}

/** The lists a person looks at most, as tables. Null: this answer has no form of its own. */
export async function tableView(t: Theme, command: Pick<Command, "name">, result: ToolResult, room: number, resolve: AssetResolver): Promise<string[] | null> {
  const data = (result.structuredContent ?? {}) as Record<string, unknown>;
  const list = <T>(key: string): T[] => (Array.isArray(data[key]) ? (data[key] as T[]) : []);
  const more = (n: number, all: unknown) => (typeof all === "number" && all > n ? ["", t.dim(`${n} of ${all}; --limit shows more`)] : []);
  switch (command.name) {
    case "list_executions": {
      const rows = list<Execution>("executions");
      if (rows.length === 0) return ["Nothing yet."];
      const lookup = await resolve(rows.map((e) => ({ chain: e.chain, asset: e.assetOut ?? e.assetIn })));
      const got = (e: Execution) => {
        const asset = e.assetOut ?? e.assetIn;
        const info = lookup(e.chain, asset);
        const amount = e.assetOut === null ? e.amountIn : e.actualOut;
        const symbol = info ? safeText(info.symbol.replace(/[«»]/g, ""), 16) : short(asset);
        return amount !== null && info ? `${formatUnits(BigInt(amount), info.decimals, 6)} ${symbol}` : symbol;
      };
      const out: string[] = table(
        t,
        rows,
        [
          { head: "", of: (e) => mark(t, e) },
          { head: "When", of: (e) => when(e.createdAt) },
          { head: "What", of: (e) => KIND[e.kind] },
          { head: "Asset", of: got, min: 12 },
          { head: "Worth", of: (e) => (e.usdValue === null ? "" : usd(e.usdValue)), right: true },
          { head: "Fee", of: (e) => (e.feeUsd === null ? "" : usd(e.feeUsd)), right: true, keep: 2 },
          { head: "Network", of: (e) => e.chain, keep: 3 },
          { head: "", of: (e) => (e.mode === "paper" ? t.dim("test") : ""), keep: 4 },
        ],
        room,
      );
      const failed = rows.filter((e) => e.error && e.status !== "confirmed").slice(0, 3);
      return [
        ...out,
        ...(failed.length > 0 ? ["", ...failed.flatMap((e) => wrap(`${mark(t, e)} ${when(e.createdAt)} ${safeText(e.error!, 400)}`, room))] : []),
        ...more(rows.length, data.total),
      ];
    }
    case "list_strategies": {
      const rows = list<Strategy>("strategies");
      if (rows.length === 0) return ["No strategy yet."];
      return table(
        t,
        rows,
        [
          { head: "", of: (s) => (s.enabled ? t.good("●") : t.dim("○")) },
          { head: "Strategy", of: (s) => safeText(s.name, 40), min: 12 },
          { head: "", of: (s) => (s.lifecycle !== "active" ? s.lifecycle : s.enabled ? "on" : t.dim("off")) },
          { head: "Of deposits", of: (s) => `${s.percentBps / 100}%`, right: true, keep: 3 },
          { head: "Buys", of: (s) => scheduleText(s), min: 14, keep: 2 },
          { head: "Networks", of: (s) => [...new Set([s.chain, ...(s.lanes ?? []).map((l) => l.chain)])].join(", "), min: 8, keep: 1 },
        ],
        room,
      );
    }
    case "list_wallets": {
      const rows = list<Wallet>("wallets");
      if (rows.length === 0) return ["No wallet yet."];
      const lines = table(
        t,
        rows,
        [
          { head: "Wallet", of: (w) => safeText(w.label, 40), min: 12 },
          { head: "Network", of: (w) => w.chain },
          { head: "Address", of: (w) => safeText(w.address, 100) },
          { head: "", of: (w) => (w.enabled ? "" : t.dim("off")), keep: 1 },
        ],
        room,
      );
      if (lines.every((l) => width(l) <= room)) return lines;
      // An address is never cut: half of one is worse than none.
      return rows.flatMap((w) => [
        `${t.bold(safeText(w.label, 40))} ${t.dim(`${w.chain}${w.enabled ? "" : ", off"}`)}`,
        ...wrap(safeText(w.address, 100), room - 2).map((l) => `  ${l}`),
      ]);
    }
    case "get_deposit_addresses":
      return addressesView(t, { strategies: list("strategies"), notInvested: list("notInvested") }, room);
    case "list_deposits": {
      const rows = list<Deposit>("deposits");
      if (rows.length === 0) return ["No deposit yet."];
      return [
        ...table(
          t,
          rows,
          [
            { head: "", of: (d) => (d.status === "confirmed" ? t.good("✓") : d.status === "pending" ? t.accent("◌") : t.dim("–")) },
            { head: "When", of: (d) => when(d.detectedAt) },
            {
              head: "Amount",
              of: (d) =>
                `${d.decimals === null ? "?" : formatUnits(BigInt(d.amount), d.decimals, 6)} ${d.asset === NATIVE ? CHAINS[d.chain].nativeSymbol : safeText(d.symbol ?? short(d.asset), 16)}`,
            },
            { head: "Worth", of: (d) => (d.usdValue === null ? "" : usd(d.usdValue)), right: true },
            { head: "Network", of: (d) => d.chain, keep: 2 },
            { head: "", of: (d) => (d.simulated ? t.dim("test") : ""), keep: 1 },
          ],
          room,
        ),
        ...more(rows.length, data.total),
      ];
    }
    case "list_baskets": {
      const rows = list<Basket>("baskets");
      if (rows.length === 0) return ["No basket yet."];
      const lookup = await resolve(rows.flatMap((b) => b.items.flatMap((i) => (i.token === "cash" ? [] : [{ chain: i.chain ?? b.chain, asset: i.token }]))));
      return rows.flatMap((b, i) => [
        ...(i > 0 ? [""] : []),
        `${t.bold(safeText(b.name, 60))} ${t.dim(b.chain)}`,
        ...b.items.map((x) => {
          const symbol = x.token === "cash" ? "cash" : (lookup(x.chain ?? b.chain, x.token)?.symbol.replace(/[«»]/g, "") ?? short(x.token));
          return `  ${pad(cut(safeText(symbol, 20), 12), 12)} ${pad(`${x.weightBps / 100}%`, 7)} ${t.accent("█".repeat(Math.max(1, Math.round((x.weightBps / 10_000) * Math.min(30, room - 26)))))}`;
        }),
      ]);
    }
    default:
      return null;
  }
}
