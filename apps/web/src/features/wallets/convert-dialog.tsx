import { useState } from "react";
import {
  CHAINS,
  formatUnits,
  NATIVE,
  type ConvertPreview,
  type ConvertResult,
  type ConvertResultLeg,
  type Wallet,
  type WalletResiduals,
} from "@diversify/shared";
import { Address } from "@/components/common/address";
import { Mascot } from "@/components/common/mascot";
import { Modal } from "@/components/common/modal";
import { ConfirmAction, ConfirmActions } from "@/components/common/confirm-dialog";
import { TokenIcon } from "@/components/common/token-icon";
import { TokenPicker } from "@/components/common/token-picker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { toned } from "@/features/live/toast-mood";
import { useConvertExecute, useConvertPreview, useConvertStatus, useWalletResiduals } from "@/hooks/use-convert";
import { ApiError } from "@/lib/api";
import { formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { amountOf, convertMood, legInDoubt, freshReady, NO_FRESH_ADDRESS, recipientOf, type FreshAddress, type RecipientChoice } from "./convert-model";
import { AmountField, PlanSummary, RecipientPicker } from "./convert-parts";

interface Props {
  wallet: Wallet | null;
  onClose: () => void;
}

/**
 * Convert and send: pick balances that are free on this wallet, the one asset they become and where it goes; review each input's
 * quote, fees and checks; confirm; follow each input to its end. The balances are chosen one by one: nothing the wallet already
 * bought is converted unless it is ticked here.
 */
export function ConvertDialog({ wallet, onClose }: Props) {
  const t = useT();
  return (
    <Modal open={wallet !== null} onOpenChange={(o) => !o && onClose()} size="md" title={wallet ? t("convert.title", { label: wallet.label }) : ""}>
      {wallet && <ConvertFlow key={wallet.id} wallet={wallet} onClose={onClose} />}
    </Modal>
  );
}

type Free = WalletResiduals["assets"][number];
type Step = "form" | "review" | "status";

function ConvertFlow({ wallet, onClose }: { wallet: Wallet; onClose: () => void }) {
  const t = useT();
  const chain = CHAINS[wallet.chain];
  const residuals = useWalletResiduals(wallet.id);
  const preview = useConvertPreview();
  const execute = useConvertExecute();
  const [step, setStep] = useState<Step>("form");
  // Selected balances: asset -> the amount typed ("" is all that is free). Nothing is selected for the owner.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [target, setTarget] = useState<string | null>(null);
  const [choice, setChoice] = useState<RecipientChoice | null>(null);
  const [fresh, setFresh] = useState<FreshAddress>(NO_FRESH_ADDRESS);
  const [plan, setPlan] = useState<ConvertPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [groupId] = useState(() => crypto.randomUUID());
  const [started, setStarted] = useState<string | null>(null);

  const free = (residuals.data?.assets ?? []).filter((a) => BigInt(a.free) > 0n).sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
  const inputs = Object.entries(picked).map(([asset, text]) => {
    const row = free.find((a) => a.asset === asset);
    return { asset, amount: row ? amountOf(text, row.decimals) : null };
  });
  const bad = inputs.find((i) => i.amount === null);
  const to = recipientOf(choice, fresh);
  const newOk = choice !== "new" || freshReady(wallet.chain, fresh);
  const ready = inputs.length > 0 && bad === undefined && target !== null && to !== null && newOk;

  async function review(selection: Record<string, string> = picked) {
    if (!target || !to) return;
    const rows = Object.entries(selection).map(([asset, text]) => ({
      asset,
      amount: amountOf(text, free.find((a) => a.asset === asset)?.decimals ?? 0) ?? "max",
    }));
    setError(null);
    try {
      setPlan(await preview.mutateAsync({ walletId: wallet.id, asset: target, to, inputs: rows }));
      setStep("review");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("convert.previewFailed"));
    }
  }

  function leaveOut(asset: string) {
    const rest = Object.fromEntries(Object.entries(picked).filter(([a]) => a !== asset));
    setPicked(rest);
    if (Object.keys(rest).length === 0) {
      setPlan(null);
      setStep("form");
      return;
    }
    void review(rest);
  }

  async function confirm() {
    if (!plan?.confirmation) return;
    setError(null);
    try {
      const result = await execute.mutateAsync({
        ...plan.confirmation,
        groupId,
        confirm: true,
        ...(plan.mode === "live" ? { acknowledgeLive: true } : {}),
        ...(plan.recipient.kind === "new_address" ? { confirmNewAddress: { password: fresh.password, saveAs: fresh.saveAs.trim() } } : {}),
      });
      setStarted(result.groupId);
      setStep("status");
    } catch (err) {
      const stale = err instanceof ApiError && ["plan_changed", "plan_expired", "plan_mismatch"].includes(err.code);
      setError(stale ? `${err.message} ${t("convert.previewAgain")}` : err instanceof Error ? err.message : t("convert.failed"));
    }
  }

  if (step === "status" && started) return <ConvertStatus wallet={wallet} groupId={started} plan={plan} onClose={onClose} />;

  if (step === "review" && plan) {
    return (
      <div className="flex flex-col gap-5">
        <PlanSummary plan={plan} onLeaveOut={leaveOut} />
        {!plan.ready && <p className="text-sm text-muted-foreground">{t("convert.notReady")}</p>}
        {error && <FieldError role="alert">{error}</FieldError>}
        <ConfirmActions>
          <Button variant="ghost" onClick={() => setStep("form")} disabled={execute.isPending || preview.isPending}>
            {t("wallets.transfer.back")}
          </Button>
          <ConfirmAction
            tone={plan.mode === "live" ? "destructive" : "default"}
            onClick={() => void confirm()}
            disabled={!plan.ready || !plan.confirmation}
            loading={execute.isPending || preview.isPending}
          >
            {t("convert.confirm")}
          </ConfirmAction>
        </ConfirmActions>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">{t("convert.intro")}</p>

      <Field>
        <FieldLabel>{t("convert.inputs")}</FieldLabel>
        {residuals.isPending && <Spinner />}
        {residuals.isError && <FieldError role="alert">{t("convert.balancesFailed")}</FieldError>}
        {residuals.data && free.length === 0 && <p className="text-sm text-muted-foreground">{t("convert.noInputs")}</p>}
        <ul className="flex flex-col divide-y rounded-lg border" aria-label={t("convert.inputs")}>
          {free.map((a) => (
            <InputRow
              key={a.asset}
              wallet={wallet}
              row={a}
              selected={a.asset in picked}
              text={picked[a.asset] ?? ""}
              onToggle={(on) => setPicked((p) => (on ? { ...p, [a.asset]: "" } : Object.fromEntries(Object.entries(p).filter(([k]) => k !== a.asset))))}
              onText={(text) => setPicked((p) => ({ ...p, [a.asset]: text }))}
            />
          ))}
        </ul>
      </Field>

      <Field>
        <FieldLabel>{t("convert.into")}</FieldLabel>
        <TokenPicker chain={wallet.chain} value={target} onChange={setTarget} allowNative placeholder={t("convert.pickAsset")} />
      </Field>

      <Field>
        <FieldLabel>{t("convert.to")}</FieldLabel>
        <RecipientPicker wallet={wallet} choice={choice} onChoice={setChoice} allowNew fresh={fresh} onFresh={setFresh} />
      </Field>

      {chain.kind === "solana" && <p className="text-xs text-muted-foreground">{t("convert.solanaNote")}</p>}
      {error && <FieldError role="alert">{error}</FieldError>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button onClick={() => void review()} disabled={!ready || preview.isPending}>
          {preview.isPending && <Spinner data-icon="inline-start" />}
          {preview.isPending ? t("convert.previewing") : t("convert.preview")}
        </Button>
      </div>
    </div>
  );
}

function InputRow({
  wallet,
  row,
  selected,
  text,
  onToggle,
  onText,
}: {
  wallet: Wallet;
  row: Free;
  selected: boolean;
  text: string;
  onToggle: (on: boolean) => void;
  onText: (text: string) => void;
}) {
  const t = useT();
  const invalid = selected && amountOf(text, row.decimals) === null;
  const typed = selected ? amountOf(text, row.decimals) : null;
  const above = typed !== null && typed !== "max" && BigInt(typed) > BigInt(row.free);
  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex items-center gap-3">
        <Checkbox
          id={`convert-${row.asset}`}
          checked={selected}
          onCheckedChange={(v) => onToggle(v === true)}
          aria-label={t("convert.select", { symbol: row.symbol })}
        />
        <label htmlFor={`convert-${row.asset}`} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
          <TokenIcon chain={wallet.chain} asset={row.asset} symbol={row.symbol} size="sm" />
          <span className="font-medium">{row.symbol}</span>
        </label>
        <span className="flex flex-col items-end text-sm tabular-nums">
          <span>{t("convert.free", { amount: formatUnits(row.free, row.decimals, 6) })}</span>
          {row.usdValue !== null && <span className="text-xs text-muted-foreground">{formatUsd(row.usdValue)}</span>}
        </span>
      </div>
      {selected && (
        <div className="flex flex-col gap-1 pl-7">
          <AmountField
            label={t("convert.amount", { symbol: row.symbol })}
            value={text}
            onChange={onText}
            placeholder={t("convert.maxPlaceholder")}
            invalid={invalid || above}
          />
          {(invalid || above) && <FieldError>{t(above ? "convert.amountAbove" : "convert.amountBad")}</FieldError>}
          {row.asset === NATIVE && <p className="text-xs text-muted-foreground">{t("convert.coinKeeps")}</p>}
        </div>
      )}
    </li>
  );
}

const STATUS_KEY = {
  waiting: "convert.status.waiting",
  converting: "convert.status.converting",
  delivering: "convert.status.delivering",
  done: "convert.status.done",
  failed: "convert.status.failed",
} as const;

/** Each input's way to its end: queued, converting, sent on, done; a failed one says why and that its money is still on the wallet. */
function ConvertStatus({ wallet, groupId, plan, onClose }: { wallet: Wallet; groupId: string; plan: ConvertPreview | null; onClose: () => void }) {
  const t = useT();
  const status = useConvertStatus(groupId);
  const data: ConvertResult | undefined = status.data;
  const target = plan?.target;
  // Known before the first answer: the line stands from the first frame.
  const { total, done } = data ?? { total: plan?.legs.length ?? 0, done: 0 };
  const inDoubt = data?.legs.filter(legInDoubt).length ?? 0;
  const failed = (data?.failed ?? 0) - inDoubt;
  const progress = failed > 0 ? t("convert.progressFailed", { done, total, failed }) : t("convert.progress", { done, total });
  return (
    <div className="flex flex-col gap-5">
      {total > 0 && (
        <div className="flex items-center gap-3">
          <Mascot mood={data ? convertMood(data) : "wait"} live className="-my-1.5 -ml-1 size-12" />
          <div className="text-sm font-medium" aria-live="polite">
            {failed + inDoubt > 0 ? toned(failed === total ? "danger" : "warning", progress) : progress}
            {inDoubt > 0 && <p className="font-normal text-muted-foreground">{t("wallets.transfer.outcome.unknownBody")}</p>}
          </div>
        </div>
      )}
      <ul className="flex flex-col divide-y">
        {(data?.legs ?? []).map((leg) => (
          <StatusLeg key={leg.execution.id} wallet={wallet} leg={leg} targetSymbol={target?.symbol ?? null} targetDecimals={target?.decimals ?? null} />
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">{plan?.mode === "live" ? t("wallets.transfer.closeContinues") : t("wallets.withdraw.noFundsMoved")}</p>
      <div className="flex justify-end">
        <Button onClick={onClose}>{t("common.done")}</Button>
      </div>
    </div>
  );
}

function StatusLeg({
  wallet,
  leg,
  targetSymbol,
  targetDecimals,
}: {
  wallet: Wallet;
  leg: ConvertResultLeg;
  targetSymbol: string | null;
  targetDecimals: number | null;
}) {
  const t = useT();
  const inDoubt = legInDoubt(leg);
  const hash = leg.forward?.txHash ?? leg.execution.txHash;
  const received = leg.received !== null && targetDecimals !== null ? formatUnits(leg.received, targetDecimals, 6) : null;
  return (
    <li className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
      <div className="flex items-center gap-2">
        <TokenIcon chain={wallet.chain} asset={leg.asset} symbol={leg.symbol} size="sm" />
        <span className="flex-1 font-medium">{leg.symbol ?? shortMiddle(leg.asset, 4, 4)}</span>
        {hash && <Address value={hash} chain={wallet.chain} kind="tx" />}
      </div>
      <p
        className={cn(
          "text-sm",
          inDoubt ? "text-warning" : leg.status === "failed" ? "text-danger" : leg.status === "done" ? "text-success" : "text-muted-foreground",
        )}
        aria-live="polite"
      >
        {t(inDoubt ? "wallets.transfer.outcome.unknownTitle" : STATUS_KEY[leg.status])}
        {leg.status === "done" && received && leg.action === "convert" ? ` · ${t("convert.received", { amount: received, symbol: targetSymbol ?? "" })}` : ""}
      </p>
      {leg.status === "failed" && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">{t("wallets.card.details")}</summary>
          <p className="mt-1 break-words [overflow-wrap:anywhere]">{serverText(leg.error) ?? t(`status.execution.${leg.execution.status}`)}</p>
          {!inDoubt && <p className="mt-1">{t("convert.stays")}</p>}
        </details>
      )}
    </li>
  );
}
