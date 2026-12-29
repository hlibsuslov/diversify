import type { ReactNode } from "react";
import { ArrowLeftRightIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { CHAINS, MAX_ALTERNATIVES } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { noFillAdvice } from "@/components/common/liquidity-chip";
import { chipModel, sizeText } from "@/components/common/liquidity-chip-model";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { isStock } from "@/lib/stocks";
import { cn } from "@/lib/utils";
import type { RowActions, RowFacts } from "./basket-row";
import { Alternatives, CheckContractButton, detailsId, IssuerFallbacks, LiquidityAdviceLine, OtherNetworkButton, SLIDER_ROWS, WeightSlider } from "./row-parts";
import { Comparison, placementLine } from "./row-placement";
import { SameCompany } from "./same-company";
import type { BasketEditor } from "./use-basket-editor";
import { listedOn, type WeightRow } from "./weight-math";

interface DetailsProps {
  editor: BasketEditor;
  row: WeightRow;
  /** The row's index in the form. */
  i: number;
  facts: RowFacts;
  actions: RowActions;
}

function Block({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <h4 className="text-sm font-semibold">{title}</h4>
      {children}
    </div>
  );
}

/** The engine's reason for this chain in one sentence, then every chain and issuer of the asset, then the same company at home. */
function WhereBought({ editor, row, facts, actions }: DetailsProps) {
  const t = useT();
  const { chain, placed, placement } = facts;
  const buyUsd = editor.buyUsdOf(row);
  const offHome = chain !== editor.form.chain && row.token.length >= 20;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <BuyCost editor={editor} row={row} facts={facts} />
      {placed && (
        <ExpandableDetails
          summary={t(placement?.options.length === 1 ? "baskets.editor.routeDetails" : "baskets.editor.compareRoutes")}
          summaryClassName="min-h-8 w-fit font-medium text-link hover:underline"
          contentClassName="pt-0"
        >
          <Comparison compact chain={chain} token={row.token} buyUsd={buyUsd} deposit={editor.deposit} onUse={actions.onUse} />
        </ExpandableDetails>
      )}
      {offHome && <SameCompany token={{ chain, address: row.token }} home={editor.form.chain} buyUsd={buyUsd} onUse={actions.onUse} />}
    </div>
  );
}

/** The cost at the selected size before network fees, with any action the owner can take. */
function BuyCost({ editor, row, facts }: Pick<DetailsProps, "editor" | "row" | "facts">) {
  const t = useT();
  const { profile, advice, chain, meta, status } = facts;
  const cost = profile?.buyCostPct ?? null;
  const line = placementLine(facts.placement, chain, row.token, t);
  const usd = sizeText(editor.buyUsdOf(row));
  const noFill = profile ? noFillAdvice(profile, chipModel(profile), t) : null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h4 className="text-sm font-semibold tabular-nums">
        {cost === null && editor.rows.length <= SLIDER_ROWS ? (
          <>
            <span className="@min-[720px]/ledger:hidden">{t("liquidity.cost")}</span>
            <span className="hidden @min-[720px]/ledger:inline">{t("baskets.editor.aBuy", { usd })}</span>
          </>
        ) : (
          t("liquidity.cost")
        )}
      </h4>
      {cost !== null && <p className="text-[13px] tabular-nums">{t("baskets.editor.thisBuy", { usd, pct: formatPct(cost, { digits: cost < 1 ? 2 : 1 }) })}</p>}
      {line && (line.text !== status?.label || !facts.placed) && (
        <p className={cn("text-[13px]", line.tone === "warning" ? "text-warning" : "text-muted-foreground")}>{line.text}</p>
      )}
      {noFill && noFill.tone === "attention" && (
        <p className="text-xs">
          {noFill.meaning} {noFill.todo}
        </p>
      )}
      {advice && (
        <LiquidityAdviceLine
          advice={advice}
          chain={chain}
          token={meta}
          listed={listedOn(editor.rows, row.chain)}
          full={(row.alternatives ?? []).length >= MAX_ALTERNATIVES}
        />
      )}
    </div>
  );
}

/** The alternatives bought while the row's own token can't be: the listed ones, the issuers one click away, and the picker. */
function Fallbacks({ editor, row, i, facts, actions }: DetailsProps) {
  const t = useT();
  const { name, chain, meta } = facts;
  const alternatives = row.alternatives ?? [];
  const full = alternatives.length >= MAX_ALTERNATIVES;
  return (
    <Block title={t("baskets.editor.ifCantBuy", { name })} className="gap-1">
      <p className="text-[13px] text-muted-foreground">{t("baskets.editor.fallbackNote", { chain: chainShortName(chain) })}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Alternatives
          alternatives={alternatives}
          tokens={new Map(editor.lookups.tokens.filter((k) => k.chain === chain).map((k) => [k.address.toLowerCase(), k]))}
          itemName={name}
          onRemove={(token) => editor.removeAlternative(i, token)}
        />
        {meta && isStock(meta) && (
          <IssuerFallbacks
            chain={chain}
            token={meta}
            itemName={name}
            listed={listedOn(editor.rows, row.chain)}
            full={full}
            onAdd={(token) => editor.addAlternative(i, token)}
          />
        )}
        <Button type="button" variant="ghost" className="-ml-2.5 text-link" size="sm" disabled={full} onClick={actions.onAddAlternative}>
          <PlusIcon data-icon="inline-start" />
          {t("baskets.dialog.addAlternative")}
        </Button>
      </div>
      {full && <p className="text-xs text-muted-foreground">{t("baskets.dialog.alternativesFull", { max: MAX_ALTERNATIVES })}</p>}
    </Block>
  );
}

/** The full token name, its flags and the row actions. */
function TokenBlock({ editor, i, facts, actions, removeLabel }: DetailsProps & { removeLabel: string }) {
  const t = useT();
  const { meta, chain, flags, name } = facts;
  return (
    <Block title={t("baskets.editor.token")} className="col-span-full gap-1 [&>h4]:sr-only">
      {meta?.name && meta.name !== name && <p className="text-xs text-muted-foreground">{[meta.stock?.ticker, meta.name].filter(Boolean).join(" · ")}</p>}
      {flags.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs">
          {flags.map((f) => (
            <li
              key={f.text}
              className={cn(f.tone === "danger" && "text-danger", f.tone === "warning" && "text-warning", f.tone === "muted" && "text-muted-foreground")}
            >
              {f.text}
            </li>
          ))}
        </ul>
      )}
      <div className="-ml-2.5 flex flex-wrap items-center gap-x-1 gap-y-1">
        <Button type="button" variant="ghost" size="sm" onClick={() => actions.onChoose(chain)}>
          <ArrowLeftRightIcon data-icon="inline-start" />
          {t("baskets.editor.replace")}
        </Button>
        {meta && <CheckContractButton token={meta} />}
        {!CHAINS[chain].testnet && <OtherNetworkButton chain={chain} onChoose={actions.onChoose} />}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto text-destructive hover:text-destructive"
          disabled={editor.rows.length <= 1}
          onClick={() => editor.remove(i)}
        >
          <Trash2Icon data-icon="inline-start" />
          {removeLabel}
        </Button>
      </div>
    </Block>
  );
}

/**
 * A row's details, under its line: where it is bought and why, what this buy costs, what is bought when it can't be, and
 * the token itself with the row's actions. Where the line has no slider (a long basket, a narrow list) the slider is its first line.
 */
export function RowDetails(props: DetailsProps & { removeLabel: string }) {
  const t = useT();
  const { editor, row, i, facts } = props;
  return (
    <section
      id={detailsId(i)}
      aria-label={t("baskets.editor.details", { name: facts.name })}
      data-row-details={i}
      className={cn("grid items-start gap-x-6 gap-y-2 bg-muted/40 p-3 @min-[660px]/ledger:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] @min-[660px]/ledger:px-5")}
    >
      <div className={cn("col-span-full flex items-center gap-3", editor.rows.length <= SLIDER_ROWS && "@min-[720px]/ledger:hidden")}>
        <WeightSlider
          inTabOrder
          label={t("baskets.dialog.rowWeight", { n: i + 1 })}
          bps={row.bps}
          onChange={(bps) => editor.setWeight(i, bps)}
          className="max-w-md flex-1"
        />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{t("baskets.editor.aBuy", { usd: sizeText(editor.buyUsdOf(row)) })}</span>
      </div>
      <WhereBought {...props} />
      <Fallbacks {...props} />
      <TokenBlock {...props} />
    </section>
  );
}
