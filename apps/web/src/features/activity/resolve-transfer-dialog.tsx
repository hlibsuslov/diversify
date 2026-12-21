import { useId, useState, type FormEvent } from "react";
import { CheckIcon } from "lucide-react";
import { toast } from "sonner";
import { formatUnits, parseUnits, type BridgeOp, type Deposit } from "@diversify/shared";
import { Modal } from "@/components/common/modal";
import { Notice } from "@/components/common/notice";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { chainShortName } from "@/features/wallets/chain-names";
import { RadioRows } from "@/features/strategies/strategy-ui";
import { useDeposits } from "@/hooks/use-activity";
import { useResolveTransfer } from "@/hooks/use-bridges";
import { useLookups } from "@/hooks/use-lookups";
import { useAssetMetaState } from "@/hooks/use-tokens";
import { ApiError } from "@/lib/api";
import { formatClock, normalizeDecimal, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { isLaneTransfer } from "./transfer-model";
import { RouteName } from "./transfer-row";
import { SignedAmount } from "./feed-parts";

type Outcome = "arrived" | "refunded" | "not_sent" | "lost";

/**
 * The owner settles a lane transfer that stopped for them (POST /api/crosschain/bridges/:id/resolve): what became of the money. A fill or
 * a refund names the deposit that paid it, its transaction and its exact amount; the server checks both against what the wallet recorded.
 * A loss credits nothing. Pending deposits seen on the wallet are offered to pick from; the fields stay open for one that is not listed.
 */
export function ResolveTransferDialog({ op, onClose }: { op: BridgeOp | null; onClose: () => void }) {
  const t = useT();
  return (
    <Modal
      open={op !== null}
      onOpenChange={(open) => !open && onClose()}
      size="sm"
      title={t("activity.transfers.resolve.title")}
      description={
        op && (
          <>
            <RouteName op={op} /> · <SignedAmount chain={op.sourceChain} asset={op.sourceAsset} amount={op.amount} sign={null} />
          </>
        )
      }
    >
      {op && <ResolveForm key={op.id} op={op} onDone={onClose} />}
    </Modal>
  );
}

function ResolveForm({ op, onDone }: { op: BridgeOp; onDone: () => void }) {
  const t = useT();
  const lookups = useLookups();
  const resolve = useResolveTransfer();
  const hashId = useId();
  const amountId = useId();
  const [outcome, setOutcome] = useState<Outcome | "">("");
  // What the owner typed or picked; null while they have not touched the fields (a single deposit seen fills them in).
  const [typed, setTyped] = useState<{ txHash: string; amount: string } | null>(null);
  const [problem, setProblem] = useState<{ hash?: string; amount?: string }>({});
  const [failure, setFailure] = useState<{ message: string; hint?: string } | null>(null);

  const pays = outcome === "arrived" || outcome === "refunded";
  // The deposit that paid it is on the destination wallet for a fill and on the source wallet for a refund.
  const onDest = outcome === "arrived";
  const chain = onDest ? op.destChain : op.sourceChain;
  const asset = onDest ? op.destAsset : op.sourceAsset;
  const wallet = lookups.wallet(onDest ? op.destWalletId : op.sourceWalletId);
  const deposits = useDeposits({ walletId: onDest ? op.destWalletId : op.sourceWalletId, limit: 100, offset: 0 }, { enabled: pays });
  const { meta, pending: metaPending } = useAssetMetaState(chain, asset);
  // The server settles from a deposit it holds for this transfer: a pending one on that wallet, in that coin, that no one has planned.
  const seen = (deposits.data?.items ?? []).filter((d) => d.status === "pending" && !d.simulated && d.asset.toLowerCase() === asset.toLowerCase());
  const decimals = meta?.decimals ?? seen[0]?.decimals ?? null;
  const symbol = meta?.symbol ?? seen[0]?.symbol ?? "";
  // An amount can only be read in base units once the coin's decimals are known: from the catalog or from a deposit seen.
  const readingCoin = pays && decimals === null && (metaPending || deposits.isPending);

  const fieldsOf = (d: Deposit) => ({ txHash: d.txHash, amount: decimals === null ? "" : formatUnits(d.amount, decimals, decimals).replace(/,/g, "") });
  const only = seen.length === 1 ? seen[0] : undefined;
  const fields = typed ?? (only ? fieldsOf(only) : { txHash: "", amount: "" });
  const { txHash, amount } = fields;

  function edit(next: Partial<typeof fields>) {
    setTyped({ ...fields, ...next });
    setProblem({});
    setFailure(null);
  }

  function choose(next: Outcome) {
    setOutcome(next);
    setTyped(null);
    setProblem({});
    setFailure(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!outcome || resolve.isPending) return;
    setFailure(null);
    if (outcome === "lost" || outcome === "not_sent") return send({ outcome });
    const hash = txHash.trim();
    let base: string | null = null;
    try {
      base = decimals === null ? null : parseUnits(normalizeDecimal(amount), decimals).toString();
    } catch {
      base = null;
    }
    const found = {
      ...(hash === "" && { hash: t("activity.transfers.resolve.txMissing") }),
      ...((base === null || BigInt(base) <= 0n) && { amount: t("activity.transfers.resolve.amountBad") }),
    };
    setProblem(found);
    if (found.hash || found.amount || base === null) return;
    return send({ outcome, txHash: hash, amount: base });
  }

  async function send(body: { outcome: Outcome; txHash?: string; amount?: string }) {
    try {
      await resolve.mutateAsync({ id: op.id, ...body });
      toast.success(t("activity.transfers.resolve.done"));
      onDone();
    } catch (err) {
      const message = err instanceof Error ? err.message : t("common.unknownError");
      setFailure({ message, ...(err instanceof ApiError && err.code === "no_deposit" && { hint: t("activity.transfers.resolve.noDeposit") }) });
    }
  }

  const lost = outcome === "lost";
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
      <RadioRows<Outcome>
        label={t("activity.transfers.resolve.question")}
        value={outcome}
        onValueChange={choose}
        choices={[
          // A bridge of the owner's own holds no pot money: only whether it was ever sent is open.
          ...(isLaneTransfer(op)
            ? [
                {
                  value: "arrived" as const,
                  label: t("activity.transfers.resolve.arrived", { chain: chainShortName(op.destChain) }),
                  hint: t("activity.transfers.resolve.arrivedHint"),
                },
                {
                  value: "refunded" as const,
                  label: t("activity.transfers.resolve.refunded", { chain: chainShortName(op.sourceChain) }),
                  hint: t("activity.transfers.resolve.refundedHint"),
                },
              ]
            : []),
          // Only while it is open whether the deposit itself landed.
          ...(op.resumeState === "SOURCE_SUBMITTED"
            ? [
                {
                  value: "not_sent" as const,
                  label: t("activity.transfers.resolve.notSent"),
                  hint: t(isLaneTransfer(op) ? "activity.transfers.resolve.notSentHint" : "activity.transfers.resolve.notSentOwnHint"),
                },
              ]
            : []),
          ...(isLaneTransfer(op)
            ? [{ value: "lost" as const, label: t("activity.transfers.resolve.lost"), hint: t("activity.transfers.resolve.lostHint") }]
            : []),
        ]}
      />
      {pays && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium text-muted-foreground">{t("activity.transfers.resolve.deposit")}</h3>
            {seen.length > 0 ? (
              <ul className="flex flex-col gap-1.5" aria-label={t("activity.transfers.resolve.seen", { wallet: wallet?.label ?? chainShortName(chain) })}>
                {seen.map((d) => {
                  const on = d.txHash.toLowerCase() === txHash.trim().toLowerCase();
                  return (
                    <li key={d.id}>
                      <button
                        type="button"
                        aria-pressed={on}
                        onClick={() => edit(fieldsOf(d))}
                        className={cn(
                          "flex w-full min-w-0 items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2 text-left text-sm outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/60",
                          on && "border-foreground/30 bg-muted/60",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {on && <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />}
                          <span className="truncate font-mono text-xs text-muted-foreground">{shortMiddle(d.txHash, 8, 6)}</span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end leading-tight">
                          <SignedAmount chain={d.chain} asset={d.asset} amount={d.amount} sign={null} className="font-medium" />
                          <span className="text-xs text-muted-foreground tabular-nums">{formatClock(d.detectedAt)}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              !deposits.isPending && (
                <p className="text-sm text-muted-foreground">{t("activity.transfers.resolve.noneSeen", { wallet: wallet?.label ?? chainShortName(chain) })}</p>
              )
            )}
          </div>
          <Field data-invalid={Boolean(problem.hash) || undefined}>
            <FieldLabel htmlFor={hashId}>{t("activity.transfers.resolve.txHash")}</FieldLabel>
            <Input
              id={hashId}
              value={txHash}
              onChange={(e) => edit({ txHash: e.target.value })}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(problem.hash)}
              aria-describedby={problem.hash ? `${hashId}-error` : undefined}
              className="font-mono text-xs"
            />
            {problem.hash && <FieldError id={`${hashId}-error`}>{problem.hash}</FieldError>}
          </Field>
          <Field data-invalid={Boolean(problem.amount) || undefined}>
            <FieldLabel htmlFor={amountId}>{t("activity.transfers.resolve.amount")}</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id={amountId}
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={(e) => edit({ amount: e.target.value })}
                aria-invalid={Boolean(problem.amount)}
                aria-describedby={problem.amount ? `${amountId}-error` : undefined}
                className="tabular-nums"
              />
              {symbol && (
                <InputGroupAddon align="inline-end">
                  <span className="text-muted-foreground">{symbol}</span>
                </InputGroupAddon>
              )}
            </InputGroup>
            {problem.amount && <FieldError id={`${amountId}-error`}>{problem.amount}</FieldError>}
          </Field>
        </div>
      )}
      {failure && <Notice role="alert" tone="danger" title={failure.message} detail={failure.hint} />}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone} disabled={resolve.isPending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" variant={lost ? "destructive" : "default"} disabled={!outcome || resolve.isPending || readingCoin}>
          {resolve.isPending && <Spinner data-icon="inline-start" />}
          {t(lost ? "activity.transfers.resolve.markLost" : "activity.transfers.resolve.settle")}
        </Button>
      </div>
    </form>
  );
}
