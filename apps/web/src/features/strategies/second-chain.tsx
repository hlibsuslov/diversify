import { useRef, useState } from "react";
import { toast } from "sonner";
import type { Basket, Strategy } from "@diversify/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { BasketSameCompany } from "@/features/baskets/same-company";
import { chainShortName } from "@/features/wallets/chain-names";
import { useLaneTransfers } from "@/hooks/use-strategies";
import { useT } from "@/lib/i18n";
import { MoveText, SEND_SIZE, SendRows } from "./send-amounts";

/** A strategy the save gives a second chain, with the basket that does it. */
export interface Gaining {
  strategy: Pick<Strategy, "id" | "name" | "minDepositUsd">;
  basket: Basket;
}

/** What to do once the save is through: `turnedOff` is the server's list of strategies whose moves the edit switched off. */
export type AfterSave = (saved: Pick<Strategy, "movesTurnedOff"> & { laneTransfers?: boolean }) => Promise<void>;

/**
 * The one question before a save gives a strategy its second chain: who carries money there. `ask` resolves null on Cancel, so the
 * caller saves nothing; else what to run after the save. "I send it myself" is stored before the save, so nothing can split first;
 * "move it for me" after it, because the server turns moves off with every edit that brings a second chain.
 */
export function useSecondChain() {
  const t = useT();
  const toggle = useLaneTransfers();
  const [asked, setAsked] = useState<Gaining[] | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const own = useRef<HTMLButtonElement>(null);
  const answer = useRef<(on: boolean | null) => void>(() => undefined);

  /** Says which strategies ended up with moves off unasked for, or against the answer. */
  const off = (names: string[]) => {
    if (names.length > 0) toast.warning(t("strategies.send.movesOff", { names: names.join(", ") }), { duration: 10_000 });
  };

  async function choose(gaining: Gaining[]): Promise<boolean | null> {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAsked(gaining);
    const on = await new Promise<boolean | null>((resolve) => {
      answer.current = resolve;
    });
    setAsked(null);
    return on;
  }

  async function ask(gaining: Gaining[]): Promise<AfterSave | null> {
    const on = gaining.length > 0 ? await choose(gaining) : false;
    if (on === null) return null;
    if (!on) for (const { strategy } of gaining) await toggle.mutateAsync({ id: strategy.id, on: false });
    return async (saved) => {
      const turnedOff = saved.movesTurnedOff ?? [];
      const known = new Set(gaining.map((g) => g.strategy.id));
      const failed: string[] = [];
      // The save is done: a switch that won't turn on leaves moves off, which is said rather than thrown.
      if (on) for (const { strategy } of gaining) await toggle.mutateAsync({ id: strategy.id, on: true }).catch(() => failed.push(strategy.name));
      off([...failed, ...turnedOff.filter((s) => !known.has(s.strategyId)).map((s) => s.name)]);
    };
  }

  /** After a save that added a deposit chain: its money is moved, as the form said, so the switch goes on. */
  const carry =
    (s: Pick<Strategy, "id" | "name">): AfterSave =>
    async (saved) => {
      if (!saved.laneTransfers) await toggle.mutateAsync({ id: s.id, on: true }).catch(() => off([s.name]));
    };

  const first = asked?.[0];
  const chains = first ? [...new Set(first.basket.items.flatMap((i) => (i.chain && i.chain !== first.basket.chain ? [i.chain] : [])))] : [];
  const chain = chains.map(chainShortName).join(", ");
  const dialog = (
    <AlertDialog open={asked !== null} onOpenChange={(open) => !open && answer.current(null)}>
      {first && asked && (
        <AlertDialogContent
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            own.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            if (!opener.current?.isConnected) return;
            e.preventDefault();
            opener.current.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">
              {asked.length === 1
                ? t("strategies.send.newChain", { chain, name: first.strategy.name })
                : t("strategies.send.newChainMany", { chain, names: asked.map((g) => g.strategy.name).join(", ") })}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-2">
                <SendRows basket={first.basket} minDepositUsd={first.strategy.minDepositUsd} />
                <BasketSameCompany basket={first.basket} batchUsd={SEND_SIZE} />
                <p className="tabular-nums">
                  {t("strategies.send.move")}: <MoveText basket={first.basket} />
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <Button variant="outline" onClick={() => answer.current(true)}>
              {t("strategies.send.move")}
            </Button>
            <AlertDialogAction ref={own} onClick={() => answer.current(false)}>
              {t("strategies.send.own")}
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
  return { ask, carry, dialog };
}
