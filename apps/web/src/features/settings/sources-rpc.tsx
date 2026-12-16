import { Link } from "react-router";
import { ServerIcon } from "lucide-react";
import { CHAINS } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { useProviders } from "@/hooks/use-providers";
import { chainName } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { EndpointSummary } from "./connections-panel";
import { chainOf } from "./connections-model";
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSection } from "./settings-section";
import { ChainName } from "./settings-form";

const SOURCE_BADGE = { env: "info", panel: "success", default: "neutral", none: "warning" } as const;

/**
 * The RPC nodes of each chain as they stand, with a way to the one place they are changed: Settings › Connections.
 * Both pages used to edit the same list (settings.sources.rpc); now each chain has one editor.
 */
export function RpcNodesSummary() {
  const t = useT();
  const providers = useProviders();
  const items = providers.data?.items.filter((i) => i.kind === "rpc") ?? [];
  return (
    <SettingsSection id="rpc" icon={ServerIcon} title={t("settings.sources.rpcTitle")} description={t("settings.sources.rpcDesc")}>
      {providers.isPending ? (
        <Skeleton className="h-40 w-full rounded-2xl" role="status" aria-label={t("settings.connections.loading")} />
      ) : providers.isError ? (
        <ErrorState error={providers.error} onRetry={() => void providers.refetch()} />
      ) : (
        <SettingsGroup list>
          {items.map((item) => {
            const chain = chainOf(item.id);
            if (!chain || !Object.hasOwn(CHAINS, chain)) return null;
            return (
              <SettingsRow
                as="li"
                key={item.id}
                label={
                  <>
                    <ChainName chain={chain} />
                    <Badge variant={SOURCE_BADGE[item.source]}>{t(`settings.connections.source.${item.source}`)}</Badge>
                  </>
                }
                help={<EndpointSummary values={item.values} />}
              >
                <Button asChild variant="outline">
                  <Link
                    to={`/settings/connections#provider-${item.id}`}
                    state={{ back: "/settings/sources#rpc" }}
                    aria-label={t("settings.sources.rpcManageFor", { chain: chainName(chain) })}
                  >
                    {t("settings.sources.rpcManage")}
                  </Link>
                </Button>
              </SettingsRow>
            );
          })}
          <li>
            <SettingsNote>{t("settings.sources.rpcNote")}</SettingsNote>
          </li>
        </SettingsGroup>
      )}
    </SettingsSection>
  );
}
