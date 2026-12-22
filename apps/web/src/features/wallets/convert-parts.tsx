import { useId, type ReactNode } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { CHAINS, formatUnits, type ChainKey, type ConvertLeg, type ConvertPreview, type Wallet } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { Notice } from "@/components/common/notice";
import { TokenIcon } from "@/components/common/token-icon";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAddressBook } from "@/hooks/use-address-book";
import { usePrimaryWallets, useWallets } from "@/hooks/use-wallets";
import { checkAddress } from "@/lib/address-check";
import { NO_FRESH_ADDRESS, type FreshAddress, type RecipientChoice } from "./convert-model";
import { formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";

/** One recipient: a native radio button (all of them share `name`), its row the label, so the keyboard and screen readers get it for free. */
function Choice({ name, checked, onSelect, children }: { name: string; checked: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <li>
      <label
        className={cn(
          "relative flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-muted has-focus-visible:bg-muted",
          checked && "bg-primary/10",
        )}
      >
        <input type="radio" name={name} checked={checked} onChange={onSelect} className="absolute inset-0 size-full cursor-pointer opacity-0" />
        {children}
      </label>
    </li>
  );
}

interface PickerProps {
  wallet: Pick<Wallet, "id" | "chain" | "label" | "address">;
  choice: RecipientChoice | null;
  onChoice: (choice: RecipientChoice) => void;
  /** Offer "another address": typed, confirmed with the master password. Not when the money moves without one (closing a strategy). */
  allowNew?: boolean;
  fresh?: FreshAddress;
  onFresh?: (fresh: FreshAddress) => void;
}

/**
 * Where the converted asset goes, as the server allows it: this wallet itself, the primary wallet of the chain, another of your wallets
 * (one whose key is held here), an address-book address, and, for a conversion the owner confirms, a typed new address.
 */
export function RecipientPicker({ wallet, choice, onChoice, allowNew = false, fresh = NO_FRESH_ADDRESS, onFresh }: PickerProps) {
  const t = useT();
  const id = useId();
  const chain = CHAINS[wallet.chain];
  const wallets = useWallets();
  const book = useAddressBook();
  const primary = usePrimaryWallets().data?.primary.find((p) => p.chain === wallet.chain);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const own = (wallets.data ?? []).filter((w) => w.chain === wallet.chain && w.enabled && w.id !== wallet.id && w.hasKey && w.keySource !== "watch");
  const listed = new Set(own.map((w) => w.address.toLowerCase()));
  const saved = (book.data ?? []).filter((e) => e.chain === wallet.chain && !same(e.address, wallet.address) && !listed.has(e.address.toLowerCase()));
  const primaryElsewhere = primary && !same(primary.address, wallet.address) ? primary : null;
  const check = choice === "new" ? checkAddress(wallet.chain, fresh.address) : null;
  const selfTyped = choice === "new" && same(fresh.address.trim(), wallet.address);
  const groups = [
    {
      key: "own",
      title: t("convert.yourWallets"),
      rows: [
        { value: "self", label: t("convert.keep"), sub: wallet.label, address: wallet.address },
        ...(primaryElsewhere
          ? [
              {
                value: "primary",
                label: t("convert.primary", { label: primaryElsewhere.label ?? t("convert.primaryFallback") }),
                sub: null,
                address: primaryElsewhere.address,
              },
            ]
          : []),
        ...own
          .filter((w) => !primaryElsewhere || !same(w.address, primaryElsewhere.address))
          .map((w) => ({ value: `wallet:${w.id}`, label: w.label, sub: null, address: w.address })),
      ],
    },
    {
      key: "saved",
      title: t("convert.addressBook"),
      rows: saved
        .filter((e) => !primaryElsewhere || !same(e.address, primaryElsewhere.address))
        .map((e) => ({ value: `address:${e.address}`, label: e.label, sub: null, address: e.address })),
    },
  ].filter((g) => g.rows.length > 0);

  return (
    <div className="flex flex-col gap-3" role="radiogroup" aria-label={t("convert.to")}>
      {groups.map((g) => (
        <div key={g.key} className="flex flex-col gap-1">
          <p id={`${id}-${g.key}`} className="px-3 text-xs font-medium text-muted-foreground">
            {g.title}
          </p>
          <ul className="flex flex-col gap-1" aria-labelledby={`${id}-${g.key}`}>
            {g.rows.map((r) => (
              <Choice key={r.value} name={id} checked={choice === r.value} onSelect={() => onChoice(r.value)}>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{r.label}</span>
                  <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <ChainIcon chain={wallet.chain} size={12} />
                    <span className="shrink-0 font-mono">{shortMiddle(r.address, 6, 4)}</span>
                    {r.sub && <span className="truncate">· {r.sub}</span>}
                  </span>
                </span>
              </Choice>
            ))}
          </ul>
        </div>
      ))}
      {allowNew && onFresh && (
        <div className="flex flex-col gap-2">
          <ul className="flex flex-col gap-1" aria-label={t("convert.anotherAddress")}>
            <Choice name={id} checked={choice === "new"} onSelect={() => onChoice("new")}>
              <span className="flex-1 font-medium">{t("convert.anotherAddress")}</span>
            </Choice>
          </ul>
          {choice === "new" && (
            <div className="flex flex-col gap-2 rounded-lg border p-3">
              <Input
                value={fresh.address}
                onChange={(ev) => onFresh({ ...fresh, address: ev.target.value })}
                placeholder={t("convert.addressPlaceholder", { chain: chain.name })}
                aria-label={t("convert.newAddress")}
                aria-invalid={check?.level === "error" || selfTyped}
                className="font-mono text-xs"
                autoComplete="off"
                spellCheck={false}
              />
              {check?.level === "error" && <FieldError>{check.message}</FieldError>}
              {selfTyped && <FieldError>{t("convert.selfAddress")}</FieldError>}
              <p className="text-xs text-muted-foreground">{t("convert.newAddressNote", { chain: chain.name })}</p>
              <Input
                type="password"
                value={fresh.password}
                onChange={(ev) => onFresh({ ...fresh, password: ev.target.value })}
                placeholder={t("convert.masterPassword")}
                aria-label={t("convert.masterPassword")}
                autoComplete="current-password"
              />
              <Input
                value={fresh.saveAs}
                onChange={(ev) => onFresh({ ...fresh, saveAs: ev.target.value })}
                placeholder={t("convert.saveAs")}
                aria-label={t("convert.saveAs")}
                maxLength={64}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const percentText = (bps: number) => formatPct(bps / 100, { digits: 2 });

/** One input of a plan: what it turns into, the price impact, the fees, and why it is refused when it is. */
function PlanLeg({
  leg,
  plan,
  chain,
  onLeaveOut,
}: {
  leg: ConvertLeg;
  plan: ConvertPreview;
  chain: ChainKey;
  onLeaveOut: ((asset: string) => void) | undefined;
}) {
  const t = useT();
  const symbol = leg.symbol ?? shortMiddle(leg.asset, 4, 4);
  const target = plan.target.symbol ?? shortMiddle(plan.target.asset, 4, 4);
  const decimals = leg.decimals ?? 0;
  const out = leg.receives !== null && plan.target.decimals !== null ? formatUnits(leg.receives, plan.target.decimals, 6) : null;
  const details = [
    leg.quote?.priceImpactBps != null ? t("convert.impact", { pct: percentText(leg.quote.priceImpactBps) }) : null,
    leg.quote && plan.target.decimals !== null
      ? t("convert.atLeast", { amount: formatUnits(leg.quote.minOut, plan.target.decimals, 6), symbol: target })
      : null,
    leg.feeUsd !== null
      ? t("convert.fees", { fee: formatUsd(leg.feeUsd), pct: leg.feePct !== null ? ` (${formatPct(leg.feePct, { digits: 2 })})` : "" })
      : null,
    leg.referenceDeviationPct !== null ? t("convert.reference", { pct: formatPct(leg.referenceDeviationPct, { sign: true, digits: 2 }) }) : null,
  ].filter((x): x is string => x !== null);
  return (
    <li className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
      <div className="flex items-center gap-2">
        <TokenIcon chain={chain} asset={leg.asset} symbol={leg.symbol} size="sm" />
        <span className="flex-1 font-medium tabular-nums">
          {formatUnits(leg.amount, decimals, 6)} {symbol}
        </span>
        {leg.usdValue !== null && <span className="text-xs text-muted-foreground tabular-nums">{formatUsd(leg.usdValue)}</span>}
      </div>
      {leg.check.ok ? (
        <p className="text-sm text-muted-foreground tabular-nums">
          {leg.action === "send" ? t("convert.sentAsIs", { symbol }) : t("convert.yields", { amount: out ?? "?", symbol: target })}
        </p>
      ) : (
        <Notice
          contentRole="alert"
          tone="danger"
          title={t("convert.refused", { reason: serverText(leg.check.reason) ?? leg.check.code ?? "" })}
          actions={
            onLeaveOut && (
              <Button type="button" variant="ghost" size="xs" onClick={() => onLeaveOut(leg.asset)}>
                {t("convert.leaveOut")}
              </Button>
            )
          }
        />
      )}
      {details.length > 0 && <p className="text-xs text-muted-foreground tabular-nums">{details.join(" · ")}</p>}
      {leg.warnings.map((w) => (
        <p key={w} className="flex items-start gap-1.5 text-xs text-warning">
          <TriangleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          {serverText(w)}
        </p>
      ))}
    </li>
  );
}

/**
 * What a preview says, in one place: each input with its quote, fees and verdict; where it goes and whether that can receive it (a
 * Solana recipient's token account costs rent the wallet pays); what blocks the operation; and the totals. The owner reads this
 * before confirming, and (in the close dialog) before closing.
 */
export function PlanSummary({ plan, onLeaveOut }: { plan: ConvertPreview; onLeaveOut?: (asset: string) => void }) {
  const t = useT();
  const chain = CHAINS[plan.chain];
  const r = plan.recipient;
  const rent = r.accountRentNative !== null && r.accountRentNative !== "0" ? r.accountRentNative : null;
  const recipientName = r.kind === "self" ? t("convert.keep") : (r.label ?? shortMiddle(r.address, 8, 6));
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col divide-y" aria-label={t("convert.inputs")}>
        {plan.legs.map((leg) => (
          <PlanLeg key={leg.asset} leg={leg} plan={plan} chain={plan.chain} onLeaveOut={onLeaveOut} />
        ))}
      </ul>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">{t("convert.into")}</dt>
        <dd className="flex items-center gap-2 font-medium">
          <TokenIcon chain={plan.chain} asset={plan.target.asset} symbol={plan.target.symbol} size="sm" />
          {plan.target.symbol ?? shortMiddle(plan.target.asset, 6, 4)}
        </dd>
        <dt className="text-muted-foreground">{t("convert.to")}</dt>
        <dd className="flex min-w-0 flex-col">
          <span className="font-medium">
            {recipientName}
            {r.kind === "new_address" && <span className="text-xs font-normal text-warning"> · {t("convert.newAddress")}</span>}
          </span>
          {r.kind !== "self" && <span className="font-mono text-xs break-all text-muted-foreground">{r.address}</span>}
          <span className="text-xs text-muted-foreground">{t(`convert.delivery.${r.delivery}`)}</span>
        </dd>
        <dt className="text-muted-foreground">{t("convert.networkFees")}</dt>
        <dd className="tabular-nums">{plan.totals.feesUsd !== null ? formatUsd(plan.totals.feesUsd) : t("convert.feeUnknown")}</dd>
        {plan.totals.inputUsd !== null && plan.totals.receivesUsd !== null && (
          <>
            <dt className="text-muted-foreground">{t("convert.total")}</dt>
            <dd className="tabular-nums">{t("convert.totalValue", { from: formatUsd(plan.totals.inputUsd), to: formatUsd(plan.totals.receivesUsd) })}</dd>
          </>
        )}
      </dl>
      {rent && (
        <p className="text-sm text-muted-foreground tabular-nums">
          {t("convert.rent", {
            amount: formatUnits(rent, chain.nativeDecimals, 6),
            symbol: chain.nativeSymbol,
            usd: r.accountRentUsd !== null ? ` (${formatUsd(r.accountRentUsd)})` : "",
          })}
        </p>
      )}
      {!r.canReceive.ok && (
        <Notice role="alert" tone="danger" title={t("convert.cannotReceive", { reason: serverText(r.canReceive.reason) ?? r.canReceive.code ?? "" })} />
      )}
      {r.warnings.map((w) => (
        <p key={w} className="flex items-start gap-1.5 text-sm text-warning">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {serverText(w)}
        </p>
      ))}
      {plan.blockers.map((b) => (
        <Notice key={b.code} role="alert" tone="danger" title={serverText(b.message)} />
      ))}
      {plan.signs && plan.mode === "live" ? (
        <p className="text-sm text-muted-foreground">{t("convert.live")}</p>
      ) : (
        <p className="text-sm text-muted-foreground">{t("convert.paper")}</p>
      )}
    </div>
  );
}

/** The amount typed for one selected balance: empty means all of what is free. */
export function AmountField({
  label,
  value,
  onChange,
  placeholder,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  invalid?: boolean;
}) {
  const id = useId();
  return (
    <Field className="gap-1">
      <FieldLabel htmlFor={id} className="sr-only">
        {label}
      </FieldLabel>
      <Input
        id={id}
        inputMode="decimal"
        value={value}
        onChange={(ev) => onChange(ev.target.value)}
        placeholder={placeholder}
        aria-invalid={invalid}
        autoComplete="off"
        className="h-8 text-right tabular-nums"
      />
    </Field>
  );
}
