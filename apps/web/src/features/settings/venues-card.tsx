import { useState } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, KeyRoundIcon, StoreIcon } from "lucide-react";
import { toast } from "sonner";
import type { ChainKey, Settings } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ChainIcon } from "@/components/common/chain-icon";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useProviders } from "@/hooks/use-providers";
import { useUpdateSettings } from "@/hooks/use-settings";
import { chainName } from "@/lib/chains";
import { bpsToPct, formatPct } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { venueState, type KeyState } from "./settings-model";
import { RowStatus, trackRow } from "./row-status";
import { SettingsGroup, SettingsSection } from "./settings-section";

type VenueKey = keyof Settings["venues"];

const VENUES: { key: VenueKey; label: MessageKey; help: MessageKey; chains: ChainKey[] }[] = [
  { key: "jupiterOrder", label: "settings.venues.jupiter", help: "settings.venues.jupiterHelp", chains: ["solana"] },
  { key: "uniswapApi", label: "settings.venues.uniswap", help: "settings.venues.uniswapHelp", chains: ["ethereum", "bsc"] },
  { key: "kyberswap", label: "settings.venues.kyber", help: "settings.venues.kyberHelp", chains: ["ethereum", "bsc"] },
];

/** A venue's route margin as a percent in the reader's number format, with only the decimals it has (50 bps → 0.5%). */
const margin = (bps: number) => formatPct(bpsToPct(bps), { digits: bps % 100 === 0 ? 0 : bps % 10 === 0 ? 1 : 2 });

const STATE_BADGE = { off: "neutral", on: "warning", onWaitingForKey: "warning" } as const;

/**
 * Execution venues beyond the routes pinned in code (owner only, each off by default). A venue is used only when its quote
 * beats the pinned route by its margin and its transaction passed the venue's guard. Each row keeps apart the owner's
 * permission (the switch and its status), the network, the condition for using it and, for Uniswap, whether its key is there.
 * Turning a venue on is confirmed; turning it off is not (apply model 1 and 2).
 */
export function VenuesCard({ settings }: { settings: Settings }) {
  const t = useT();
  const venues = settings.venues;
  const mutation = useUpdateSettings();
  const providers = useProviders();
  const [confirming, setConfirming] = useState<VenueKey | null>(null);

  /** The key a venue cannot run without is the one the server marks with that venue (engine/key-providers.ts); none marked: not needed. */
  const keyItem = (venue: VenueKey) => providers.data?.items.find((i) => i.venue === venue);
  const keyState = (venue: VenueKey): KeyState => {
    if (!providers.data) return "unknown";
    const item = keyItem(venue);
    if (!item) return "notNeeded";
    return item.source === "none" ? "missing" : "set";
  };

  const set = (key: VenueKey, enabled: boolean) =>
    trackRow(`venue-${key}`, () => mutation.mutateAsync({ venues: { ...venues, [key]: { ...venues[key], enabled } } })).then(() =>
      enabled ? toast.warning(t("settings.venues.onToast")) : toast.success(t("settings.venues.offToast")),
    );

  const pending = confirming ? VENUES.find((v) => v.key === confirming) : undefined;

  return (
    <SettingsSection id="venues" icon={StoreIcon} title={t("settings.venues.title")} description={t("settings.venues.desc")}>
      <SettingsGroup list>
        {VENUES.map((v) => {
          const key = keyState(v.key);
          const state = venueState(venues[v.key].enabled, key);
          const id = `venue-${v.key}`;
          return (
            <li key={v.key} className="flex flex-col gap-3 px-4 py-4 sm:px-5">
              <div className="flex items-start justify-between gap-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
                    <label htmlFor={id}>{t(v.label)}</label>
                    <Badge variant={STATE_BADGE[state]}>{t(`settings.venues.state.${state}`)}</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{t(v.help)}</p>
                </div>
                <span className="mt-0.5 flex shrink-0 items-center gap-3">
                  <RowStatus id={id} />
                  <Switch
                    id={id}
                    checked={venues[v.key].enabled}
                    disabled={mutation.isPending}
                    onCheckedChange={(on) => (on ? setConfirming(v.key) : void set(v.key, false).catch(() => undefined))}
                  />
                </span>
              </div>
              <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t("settings.venues.network")}</dt>
                <dd className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {v.chains.map((c) => (
                    <span key={c} className="inline-flex items-center gap-1.5">
                      <ChainIcon chain={c} size={16} />
                      {chainName(c)}
                    </span>
                  ))}
                </dd>
                <dt className="text-muted-foreground">{t("settings.venues.usedWhen")}</dt>
                <dd>{t("settings.venues.usedWhenValue", { pct: margin(venues[v.key].minAdvantageBps) })}</dd>
                {key !== "notNeeded" && key !== "unknown" && (
                  <>
                    <dt className="text-muted-foreground">{t("settings.venues.apiKey")}</dt>
                    <dd className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="inline-flex items-center gap-1.5">
                        <KeyRoundIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        {key === "set" ? t("settings.venues.keySet") : t("settings.venues.keyMissing")}
                      </span>
                      {key === "missing" && (
                        <Button asChild variant="link" size="sm" className="h-auto px-0 py-0.5">
                          <Link to={`/settings/connections#provider-${keyItem(v.key)?.id}`} state={{ back: "/settings/buying#venues" }}>
                            {t("settings.venues.setUpKey")}
                            <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                          </Link>
                        </Button>
                      )}
                    </dd>
                  </>
                )}
              </dl>
              {state === "onWaitingForKey" && <p className="text-sm text-warning">{t("settings.venues.waitingForKey")}</p>}
            </li>
          );
        })}
      </SettingsGroup>
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={t("settings.venues.confirmTitle")}
        description={t("settings.venues.confirmDesc")}
        confirmLabel={t("settings.venues.confirmLabel", { venue: pending ? t(pending.label) : "" })}
        variant="warning"
        pending={mutation.isPending}
        onConfirm={async () => {
          if (confirming) await set(confirming, true);
          setConfirming(null);
        }}
      >
        {pending && (
          <ul className="flex flex-col gap-1 text-sm">
            <li className="font-medium">{t(pending.label)}</li>
            <li className="text-muted-foreground">{t("settings.venues.usedWhenValue", { pct: margin(venues[pending.key].minAdvantageBps) })}</li>
            {keyState(pending.key) === "missing" && <li className="text-warning">{t("settings.venues.waitingForKey")}</li>}
          </ul>
        )}
      </ConfirmDialog>
    </SettingsSection>
  );
}
