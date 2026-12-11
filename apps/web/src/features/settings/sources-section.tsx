import { useEffect } from "react";
import { useLocation } from "react-router";
import { CHAINS } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { useOverview } from "@/hooks/use-overview";
import { useSettings } from "@/hooks/use-settings";
import { MAINNET_KEYS, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { SettingsPage } from "./settings-section";
import { SourcesForm } from "./sources-form";

/** Your own explorers, contract checkers and RPC nodes instead of ours or third parties'. */
export default function SourcesSection() {
  const t = useT();
  const settings = useSettings();
  const overview = useOverview();
  const { hash } = useLocation();
  const s = settings.data;
  const ready = Boolean(s);

  // The gear icons link to #explorers, #checkers and #rpc; the page loads lazily, so scroll once the sections exist.
  useEffect(() => {
    if (ready && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [ready, hash]);

  const status = overview.data?.chains ?? [];
  const chains = s
    ? ORDERED_CHAIN_KEYS.filter(
        (k) =>
          CHAINS[k].kind !== "mock" &&
          (status.length === 0 ? MAINNET_KEYS.includes(k) : status.some((c) => c.key === k && c.enabled) || k in s.sources.explorers || k in s.sources.rpc),
      ).map((key) => ({
        key,
        rpcHost: status.find((c) => c.key === key)?.rpcHost ?? null,
      }))
    : [];
  // The form remounts when the saved sources or the chain list change, so edits always start from the server state.
  const formKey = s ? JSON.stringify([s.sources, chains]) : "";

  return (
    <SettingsPage title={t("settings.sources.nav")} description={t("settings.sources.description")}>
      {settings.isPending ? (
        <Skeleton className="h-64 w-full rounded-2xl" role="status" aria-label={t("settings.loading")} />
      ) : settings.isError || !s ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <SourcesForm key={formKey} settings={s} chains={chains} />
      )}
    </SettingsPage>
  );
}
