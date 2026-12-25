import { useState } from "react";
import { ChartCandlestickIcon } from "lucide-react";
import { toast } from "sonner";
import { DEFAULT_PRICING_POLICY, type PricingPolicy, type PricingPolicyApplyResult, type Settings } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { POLICY_ORDER } from "@/features/strategies/policy-model";
import { PolicyStripPreview } from "@/features/strategies/policy-strip";
import { useApplyPricingPolicy, usePricingPolicyPreview } from "@/hooks/use-market";
import { useUpdateSettings } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { RowStatus, trackRow } from "./row-status";
import { SettingsGroup, SettingsRow, SettingsSection } from "./settings-section";

function PolicySelect({
  id,
  value,
  onChange,
  disabled,
  className,
}: {
  id: string;
  value: PricingPolicy;
  onChange: (p: PricingPolicy) => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useT();
  return (
    <Select value={value} onValueChange={(v) => onChange(v as PricingPolicy)} disabled={disabled ?? false}>
      <SelectTrigger id={id} size="lg" className={cn("w-full", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {POLICY_ORDER.map((p) => (
            <SelectItem key={p} value={p}>
              {t(`strategies.policy.${p}.name`)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

/** What the apply dialog says about each strategy the policy reaches: it changes (from → to, buys replanned), is skipped, or already has it. */
function ApplyRow({ row, policy }: { row: PricingPolicyApplyResult["strategies"][number]; policy: PricingPolicy }) {
  const t = useT();
  const changes = row.changes && !row.needsPremiumLimit;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
        <span className={cn("truncate text-sm font-medium", !row.changes && "text-muted-foreground")}>{row.name}</span>
        {changes && row.unsignedBuys > 0 && (
          <span className="text-xs text-muted-foreground">{t.plural("settings.pricing.dialog.replannedRow", row.unsignedBuys)}</span>
        )}
      </div>
      {!row.changes ? (
        <span className="text-xs text-muted-foreground">{t("settings.pricing.dialog.same")}</span>
      ) : row.needsPremiumLimit ? (
        <Badge variant="warning">{t("settings.pricing.dialog.needsPremium")}</Badge>
      ) : (
        <span className="text-xs text-muted-foreground">
          {t(`strategies.brief.policy.${row.from}`)} → <span className="font-medium text-foreground">{t(`strategies.brief.policy.${policy}`)}</span>
        </span>
      )}
    </li>
  );
}

/**
 * Sets one pricing policy on the open strategies that buy stocks: a dry run lists which change and how many unsigned buys that
 * replans, and only then Apply sends it. It is a change of plan, so the dialog says that in its description.
 */
function ApplyDialog({ initial, onClose }: { initial: PricingPolicy; onClose: () => void }) {
  const t = useT();
  const [policy, setPolicy] = useState<PricingPolicy>(initial);
  const preview = usePricingPolicyPreview(policy, true);
  const apply = useApplyPricingPolicy();
  const rows = preview.data?.strategies ?? [];
  const changing = rows.filter((r) => r.changes && !r.needsPremiumLimit);
  const replanned = changing.reduce((sum, r) => sum + r.unsignedBuys, 0);

  async function confirm() {
    const result = await apply.mutateAsync(policy);
    const done = result.strategies.filter((r) => r.changes && !r.needsPremiumLimit).length;
    toast.success(t("settings.pricing.dialog.done"), { description: t.plural("settings.pricing.dialog.doneDetail", done) });
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("settings.pricing.dialog.title")}
      description={t("settings.pricing.dialog.desc")}
      variant="warning"
      confirmLabel={t.plural("settings.pricing.dialog.confirm", changing.length)}
      pending={apply.isPending}
      disabled={changing.length === 0 || preview.isPending}
      onConfirm={confirm}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor="apply-policy">{t("settings.pricing.dialog.policy")}</FieldLabel>
          <PolicySelect id="apply-policy" value={policy} onChange={setPolicy} disabled={apply.isPending} />
          <PolicyStripPreview policy={policy} className="mt-1" />
        </div>
        <div aria-live="polite" className="flex flex-col gap-3">
          {preview.isPending ? (
            <div className="flex flex-col gap-2" role="status" aria-label={t("settings.pricing.dialog.loading")}>
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : preview.isError ? (
            <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("settings.pricing.dialog.none")}</p>
          ) : (
            <>
              <p className="text-sm font-medium">
                {changing.length === 0
                  ? t("settings.pricing.dialog.nothing")
                  : `${t.plural("settings.pricing.dialog.changes", changing.length)} · ${t.plural("settings.pricing.dialog.replanned", replanned)}`}
              </p>
              <ul aria-label={t("settings.pricing.dialog.list")} className="flex flex-col gap-2">
                {rows.map((row) => (
                  <ApplyRow key={row.id} row={row} policy={policy} />
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </ConfirmDialog>
  );
}

/**
 * Stock buying for the whole account: the pricing policy a new strategy starts on (saved at once, apply model 1: it touches no
 * saved strategy), and a way to set one policy on the strategies that exist.
 */
export function PricingPolicyCard({ settings }: { settings: Settings }) {
  const t = useT();
  const mutation = useUpdateSettings();
  const [applying, setApplying] = useState(false);
  const current = settings.defaultPricingPolicy ?? DEFAULT_PRICING_POLICY;

  return (
    <SettingsSection id="stock-buying" icon={ChartCandlestickIcon} title={t("settings.pricing.title")} description={t("settings.pricing.desc")}>
      <SettingsGroup>
        <SettingsRow label={t("settings.pricing.defaultLabel")} htmlFor="default-policy" help={t("settings.pricing.defaultHelp")}>
          {/* The week under the choice, both as wide as the row allows: side by side the strip ran out of the card. */}
          <div className="flex w-full min-w-0 flex-col gap-3 sm:w-72">
            <PolicySelect
              id="default-policy"
              value={current}
              disabled={mutation.isPending}
              onChange={(defaultPricingPolicy) =>
                void trackRow("default-policy", () => mutation.mutateAsync({ defaultPricingPolicy })).then(
                  () => toast.success(t("settings.pricing.saved")),
                  () => undefined,
                )
              }
            />
            <PolicyStripPreview policy={current} />
            <RowStatus id="default-policy" />
          </div>
        </SettingsRow>
        <SettingsRow label={t("settings.pricing.applyLabel")} help={t("settings.pricing.applyHelp")}>
          <Button variant="outline" size="lg" onClick={() => setApplying(true)}>
            {t("settings.pricing.apply")}
          </Button>
        </SettingsRow>
      </SettingsGroup>
      {applying && <ApplyDialog initial={current} onClose={() => setApplying(false)} />}
    </SettingsSection>
  );
}
