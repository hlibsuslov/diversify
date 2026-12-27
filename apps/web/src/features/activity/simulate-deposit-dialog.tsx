import { normalizeDecimal } from "@/lib/format";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { NATIVE, parseUnits } from "@diversify/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FigureHeader } from "@/components/common/secret-header";
import { writingMood } from "@/components/common/window-form";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChainIcon } from "@/components/common/chain-icon";
import { TokenPicker } from "@/components/common/token-picker";
import { says } from "@/features/live/toast-mood";
import { useSettings } from "@/hooks/use-settings";
import { useSimulateDeposit } from "@/hooks/use-activity";
import { useStrategies } from "@/hooks/use-strategies";
import { useAssetMeta } from "@/hooks/use-tokens";
import { useWallets } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";

export function SimulateDepositDialog() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const wallets = useWallets();
  const settings = useSettings();
  const simulate = useSimulateDeposit();
  const strategies = useStrategies();
  const [walletId, setWalletId] = useState("");
  const [asset, setAsset] = useState<string>(NATIVE);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);

  const eligible = (wallets.data ?? []).filter((w) => w.role === "deposit");
  const wallet = eligible.find((w) => w.id === walletId);
  const meta = useAssetMeta(wallet?.chain ?? "mock", wallet ? asset : null);
  // Who could react, said before the action: the running strategies on this wallet. Whether each one takes this token is
  // the engine's call (what it pays with, what its basket holds), so the line names them without promising a buy.
  // A strategy with lanes takes deposits on each lane's wallet, not only its primary one.
  const running = wallet ? (strategies.data ?? []).filter((s) => s.enabled && (s.walletId === wallet.id || s.lanes.some((l) => l.walletId === wallet.id))) : [];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!wallet || !meta) {
      setError(t("activity.sim.choose"));
      return;
    }
    let base: bigint;
    try {
      base = parseUnits(normalizeDecimal(amount), meta.decimals);
    } catch (err) {
      setError(
        /decimal/i.test(err instanceof Error ? err.message : "")
          ? t("wallets.withdraw.tooManyDecimals", { max: meta.decimals })
          : t("wallets.withdraw.invalidAmount"),
      );
      return;
    }
    if (base <= 0n) {
      setError(t("wallets.withdraw.aboveZero"));
      return;
    }
    try {
      await simulate.mutateAsync({ walletId: wallet.id, asset, amount: base.toString() });
      toast.success(t("activity.sim.created"), { description: t("activity.sim.createdDesc"), ...says("resume") });
      setOpen(false);
      setAmount("");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("activity.sim.failed"));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setError(null);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">{t("activity.sim.trigger")}</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <FigureHeader mood={writingMood(amount)} title={t("activity.sim.title")}>
          {t("activity.sim.desc")}
        </FigureHeader>
        <Alert variant={settings.data?.tradingMode === "live" ? "danger" : "info"}>
          <AlertTitle className="text-sm font-semibold">{t("activity.sim.alertTitle")}</AlertTitle>
          <AlertDescription>{settings.data?.tradingMode === "live" ? t("activity.sim.alertLive") : t("activity.sim.alertPaper")}</AlertDescription>
        </Alert>
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="sim-wallet">{t("strategies.source.wallet")}</FieldLabel>
              <Select
                value={walletId}
                onValueChange={(v) => {
                  setWalletId(v);
                  setAsset(NATIVE);
                }}
              >
                <SelectTrigger id="sim-wallet" className="w-full">
                  <SelectValue placeholder={t("activity.sim.chooseWallet")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {eligible.map((w) => (
                      <SelectItem key={w.id} value={w.id}>
                        <span className="flex items-center gap-2">
                          <ChainIcon chain={w.chain} size={14} />
                          {w.label}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="sim-asset">{t("wallets.withdraw.asset")}</FieldLabel>
              <TokenPicker id="sim-asset" chain={wallet?.chain} value={asset} allowNative onChange={setAsset} />
            </Field>
            <Field>
              <FieldLabel htmlFor="sim-amount">{t("wallets.withdraw.amount")}</FieldLabel>
              <Input
                id="sim-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={meta ? `0.0 ${meta.symbol}` : "0.0"}
                className="tabular-nums"
                autoComplete="off"
              />
            </Field>
          </FieldGroup>
          {wallet && strategies.data && (
            <p className="text-sm text-muted-foreground" data-testid="sim-strategies">
              {running.length > 0 ? t("activity.sim.strategies", { names: running.map((s) => s.name).join(", ") }) : t("activity.sim.noStrategies")}
            </p>
          )}
          {error && <FieldError role="alert">{error}</FieldError>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!wallet || !amount.trim()} loading={simulate.isPending}>
              {t("activity.sim.trigger")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
