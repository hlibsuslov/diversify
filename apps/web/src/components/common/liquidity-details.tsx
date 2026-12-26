import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { CHAINS, type Token } from "@diversify/shared";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import type { LiquidityView, LookupState, useLiquidityLookup } from "@/hooks/use-liquidity";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useSwipeDown } from "@/hooks/use-swipe-down";
import { formatCompactUsd, formatPct, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { issuerName, stockPremiumPct } from "@/lib/stocks";
import { cn } from "@/lib/utils";
import { ChainLabel } from "./chain-icon";
import { LIQUIDITY_DOT, noFillAdvice } from "./liquidity-chip";
import { chipText, depthText, lookupChipModel, waitText } from "./liquidity-chip-model";
import { riskTexts, tokenRisks } from "./risk-notes";
import { contractNotes, useNoteLabel } from "./status-badges";
import { tokenIssuer } from "./token-picker-model";

/** What a row's badge needs to open the details, and to say that they are open. */
export interface DetailsOpener {
  open: (token: Token, badge: HTMLElement) => void;
  isOpen: (token: Token) => boolean;
}

/**
 * One details window for a whole list: a popover beside the pressed badge, a sheet from the bottom on a phone. It shows what the list
 * already has and asks the server nothing. Closing it returns the focus to the badge, or to `fallback` when its row is gone.
 */
export function useLiquidityDetails(lookup: ReturnType<typeof useLiquidityLookup>, fallback: RefObject<HTMLElement | null>) {
  const [token, setToken] = useState<Token | null>(null);
  const [shown, setShown] = useState(false);
  const badge = useRef<HTMLElement | null>(null);
  const opener: DetailsOpener = {
    open: (next, from) => {
      badge.current = from;
      setToken(next);
      setShown(true);
    },
    isOpen: (t) => shown && token?.chain === t.chain && token.address === t.address,
  };
  const returnFocus = (e: Event) => {
    e.preventDefault();
    (badge.current?.isConnected ? badge.current : fallback.current)?.focus({ preventScroll: true });
  };
  const element = token && (
    <LiquidityWindow open={shown} onClose={() => setShown(false)} badge={badge} onReturnFocus={returnFocus}>
      {(title) => <LiquidityDetails token={token} title={title} {...lookup(token.chain, token.address)} />}
    </LiquidityWindow>
  );
  return { opener, element };
}

function LiquidityWindow({
  open,
  onClose,
  badge,
  onReturnFocus,
  children,
}: {
  open: boolean;
  onClose: () => void;
  badge: RefObject<HTMLElement | null>;
  onReturnFocus: (e: Event) => void;
  children: (title: ReactNode) => ReactNode;
}) {
  const t = useT();
  const id = useId();
  const wide = useMediaQuery("(min-width: 640px)");
  const swipe = useSwipeDown(onClose);
  const onOpenChange = (next: boolean) => !next && onClose();
  if (wide) {
    return (
      // Modal: a press outside only closes it, and never also picks the row under the pointer.
      <Popover modal open={open} onOpenChange={onOpenChange}>
        <PopoverAnchor virtualRef={badge as RefObject<HTMLElement>} />
        <PopoverContent
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-labelledby={id}
          className="w-[19rem] gap-3 rounded-2xl p-4 shadow-lg"
          onCloseAutoFocus={onReturnFocus}
        >
          {children(
            <h2 id={id} className="text-sm font-semibold">
              {t("liquidity.details.title")}
            </h2>,
          )}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={onReturnFocus}
        className="top-auto bottom-0 left-0 flex max-h-[70dvh] max-w-full translate-x-0 translate-y-0 flex-col gap-3 overflow-y-auto overscroll-contain rounded-t-3xl rounded-b-none px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] data-closed:slide-out-to-bottom-8 data-open:slide-in-from-bottom-8"
        {...swipe}
      >
        <span aria-hidden="true" className="absolute top-2 left-1/2 h-1 w-9 -translate-x-1/2 rounded-full bg-muted-foreground/30" />
        {children(<DialogTitle className="pr-10 text-base font-semibold">{t("liquidity.details.title")}</DialogTitle>)}
      </DialogContent>
    </Dialog>
  );
}

/** Everything the list knows about one token's liquidity: what quotes proved, then the pools as context, then the warnings. */
function LiquidityDetails({ token, title, profile, state }: { token: Token; title: ReactNode; profile: LiquidityView | undefined; state: LookupState }) {
  const t = useT();
  const noteLabel = useNoteLabel();
  const model = lookupChipModel(profile, state === "loading" ? "ready" : state);
  const advice = noFillAdvice(profile, model, t);
  const issuer = issuerName(tokenIssuer(token));
  const pools = token.market?.liquidityUsd ?? profile?.poolsUsd ?? null;
  const premium = token.assetClass === "stock" ? stockPremiumPct(token) : null;
  const measured = Boolean(profile && profile.steps.length > 0);
  const risks = riskTexts(tokenRisks(token, !CHAINS[token.chain].testnet), contractNotes(token.risk).map(noteLabel), t);
  const notes = [
    advice?.tone === "attention" && `${advice.meaning} ${advice.todo}`.trim(),
    model.wait && waitText(model.wait, t),
    !measured && pools !== null && t("liquidity.details.poolsNote"),
    profile?.session === "closed" && t("liquidity.offSession"),
    profile?.marketMaker && t("liquidity.marketMaker"),
  ].filter((x): x is string => Boolean(x));
  return (
    <>
      <div className="flex flex-col gap-0.5">
        {title}
        <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{token.symbol}</span>
          {issuer && <span>· {issuer}</span>}
          <span aria-hidden="true">·</span>
          <ChainLabel chain={token.chain} short size={14} className="gap-1" />
        </p>
      </div>
      <dl className="flex flex-col divide-y divide-border/70 text-sm">
        <Fact name={t("liquidity.details.status")}>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", LIQUIDITY_DOT[model.tone])} />
            {advice?.label ?? chipText(model, t).name}
          </span>
        </Fact>
        <Fact name={t("liquidity.details.depth")}>{depthText(model, profile, t)}</Fact>
        <Fact name={t("liquidity.details.pools")}>{pools !== null && formatCompactUsd(pools)}</Fact>
        <Fact name={t("liquidity.details.share")}>{premium !== null && formatPct(premium, { sign: true })}</Fact>
        <Fact name={t("liquidity.details.checked")}>{measured && profile?.checkedAt && timeAgo(profile.checkedAt)}</Fact>
      </dl>
      {risks.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-warning">
          {risks.map((risk) => (
            <li key={risk} className="flex gap-1.5">
              <TriangleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
              {risk}
            </li>
          ))}
        </ul>
      )}
      {notes.length > 0 && (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          {notes.map((note) => (
            <p key={note} className="first-letter:uppercase">
              {note}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

/** One line of the details, or nothing when the list has no value for it. */
function Fact({ name, children }: { name: string; children: ReactNode }) {
  if (children === null || children === undefined || children === false || children === "") return null;
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 first:pt-0 last:pb-0">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}
