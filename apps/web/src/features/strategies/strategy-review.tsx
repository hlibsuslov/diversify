import { CircleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { CHAINS } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { useAddressBook } from "@/hooks/use-address-book";
import { chainShortName } from "@/features/wallets/chain-names";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { draftBasket, SendRows, spansChains } from "./send-amounts";
import { scheduleSummary } from "./advanced-summary";
import { customizedKeys } from "./details-model";
import { familyField, minDepositValue, percentValue, triggerAssets } from "./strategy-draft";
import type { StrategyFieldsProps } from "./strategy-fields";
import { sectionFields, sectionLabel, type StrategySettingsSection } from "./strategy-sections";
import { autoStrategyName } from "./strategy-summary";
import { depositWords } from "./strategy-words";
import { OPTIONAL_GROUPS } from "./wizard-model";

interface Row {
  /** The section Edit and Fix open. */
  target: StrategySettingsSection;
  /** The sections whose errors the row shows. */
  covers: readonly StrategySettingsSection[];
  title: string;
  value: string;
  detail?: ReactNode;
}

/**
 * The last step of a new strategy: every choice read back in one line, with the way back to it. A step with an error shows its
 * first message and "Fix" instead of "Edit".
 */
export function StrategyReview({
  draft,
  errors,
  wallets,
  usesLanes,
  baskets,
  chain,
  families,
  stocks,
  onOpen,
}: StrategyFieldsProps & { usesLanes: boolean; onOpen: (key: StrategySettingsSection) => void }) {
  const t = useT();
  const book = useAddressBook();
  const named = (address: string) => book.data?.find((a) => a.address.toLowerCase() === address.toLowerCase())?.label ?? shortMiddle(address, 6, 5);
  const title = (key: StrategySettingsSection) => t(sectionLabel(key, true));

  const pct = percentValue(draft);
  const address =
    draft.addressMode === "new" && chain
      ? t("strategies.wizard.newAddressOn", { chain: CHAINS[chain].name })
      : (wallets.find((w) => w.id === draft.walletId)?.label ?? "");
  const basketName = (id: string) => baskets.find((b) => b.id === id)?.name ?? "";
  const buys =
    draft.allocMode === "basket"
      ? basketName(draft.basketId)
      : [t("strategies.allocation.rotation"), draft.rotationBasketIds.map(basketName).filter(Boolean).join(" → ")].filter(Boolean).join(" · ");
  const forwards = (families.length > 0 ? families.map(familyField) : (["forwardTo"] as const))
    .map((field) => draft[field].trim())
    .filter(Boolean)
    .map(named);
  const changed = customizedKeys(draft).filter((k): k is (typeof OPTIONAL_GROUPS)[number] => (OPTIONAL_GROUPS as readonly string[]).includes(k));

  const sendBasket = draftBasket(baskets, draft);
  const rows: Row[] = [
    { target: "general", covers: ["general"], title: title("general"), value: draft.name.trim() || autoStrategyName(draft, baskets) },
    {
      target: "source",
      covers: ["source"],
      title: title("source"),
      value: chain && Number.isFinite(pct) ? depositWords(chain, pct, triggerAssets(draft), usesLanes) : "",
      detail: [address, draft.depositChains.length > 0 && t("strategies.source.alsoOn", { chains: draft.depositChains.map(chainShortName).join(", ") })]
        .filter(Boolean)
        .join(" · "),
    },
    {
      target: "allocation",
      covers: ["allocation"],
      title: title("allocation"),
      value: buys,
      ...(spansChains(baskets, draft) && {
        detail:
          draft.laneTransfers || draft.depositChains.length > 0 ? (
            t("strategies.send.moved")
          ) : (
            <SendRows basket={sendBasket} minDepositUsd={minDepositValue(draft)} />
          ),
      }),
    },
    {
      target: "timing",
      covers: ["timing"],
      title: title("timing"),
      value: scheduleSummary(draft),
      ...(stocks.hasStocks && { detail: t(`strategies.policy.${draft.pricingPolicy}.name`) }),
    },
    {
      target: "destination",
      covers: ["destination"],
      title: title("destination"),
      value:
        draft.destMode === "hold"
          ? t("strategies.destination.hold")
          : forwards.length > 0
            ? `${t("strategies.destination.sendTo")} ${forwards.join(", ")}`
            : "",
    },
    {
      target: changed[0] ?? OPTIONAL_GROUPS[0],
      covers: OPTIONAL_GROUPS,
      title: t("strategies.wizard.optional"),
      value: changed.length > 0 ? changed.map((k) => t(sectionLabel(k, true))).join(", ") : t("strategies.wizard.defaults"),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <ul aria-label={t("strategies.wizard.review")} className="divide-y divide-border/70 border-y border-border/70">
        {rows.map((row) => {
          const invalid = row.covers.find((key) => sectionFields(key).some((field) => errors[field]));
          const error = invalid
            ? sectionFields(invalid)
                .map((field) => errors[field])
                .find(Boolean)
            : undefined;
          const target = invalid ?? row.target;
          return (
            <li key={row.title} className="flex items-start gap-3 py-3">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:grid sm:grid-cols-[minmax(8rem,30%)_minmax(0,1fr)] sm:gap-4">
                <span className="text-sm text-muted-foreground">{row.title}</span>
                <div className="flex min-w-0 flex-col gap-0.5 text-sm">
                  {error ? (
                    <span className="flex items-start gap-1.5 font-medium text-destructive">
                      <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                      <span>{error}</span>
                    </span>
                  ) : (
                    <span className={cn("font-medium wrap-anywhere", !row.value && "text-muted-foreground")}>{row.value || "—"}</span>
                  )}
                  {row.detail && <span className="text-muted-foreground wrap-anywhere">{row.detail}</span>}
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant={error ? "outline" : "ghost"}
                className="shrink-0"
                aria-label={t(error ? "strategies.wizard.fixStep" : "strategies.wizard.editStep", { step: row.title })}
                onClick={() => onOpen(target)}
              >
                {t(error ? "strategies.wizard.fix" : "strategies.wizard.edit")}
              </Button>
            </li>
          );
        })}
      </ul>
      <p className="text-sm text-muted-foreground">{t(draft.enabled ? "strategies.wizard.startsCollecting" : "strategies.wizard.startsPaused")}</p>
    </div>
  );
}
