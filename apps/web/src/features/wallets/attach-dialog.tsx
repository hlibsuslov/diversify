import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import type { Strategy, Wallet } from "@diversify/shared";
import { Modal } from "@/components/common/modal";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { ChoiceCards } from "@/features/strategies/strategy-ui";
import { useSaveStrategy } from "@/hooks/use-strategies";
import { useT } from "@/lib/i18n";
import { chainShortName } from "./chain-names";
import { movedTo } from "./wallet-groups";

interface Props {
  wallet: Wallet | null;
  strategies: Strategy[];
  wallets: Wallet[];
  onClose: () => void;
}

/** Puts a wallet no strategy uses back to work: an existing strategy on its chain takes deposits there, or a new one starts on it. */
export function AttachDialog({ wallet, ...rest }: Props) {
  const t = useT();
  return (
    <Modal
      open={wallet !== null}
      onOpenChange={(o) => !o && rest.onClose()}
      size="sm"
      title={wallet ? t("wallets.attach.title", { label: wallet.label }) : ""}
      description={t("wallets.attach.desc")}
    >
      {wallet && <AttachForm key={wallet.id} wallet={wallet} {...rest} />}
    </Modal>
  );
}

function AttachForm({ wallet, strategies, wallets, onClose }: Props & { wallet: Wallet }) {
  const t = useT();
  const save = useSaveStrategy();
  const [picked, setPicked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const choices = strategies.filter((s) => s.chain === wallet.chain);
  const labelOf = (id: string) => wallets.find((w) => w.id === id)?.label ?? t("strategies.list.unknownWallet");

  async function attach() {
    const strategy = choices.find((s) => s.id === picked);
    if (!strategy) return;
    setError(null);
    try {
      // The server refuses a strategy that already has deposits or trades: they belong to its address. Its message says so.
      await save.mutateAsync({ id: strategy.id, input: movedTo(strategy, wallet.id) });
      toast.success(t("wallets.attach.done", { name: strategy.name, label: wallet.label }));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("wallets.attach.failed"));
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {choices.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("wallets.attach.none", { chain: chainShortName(wallet.chain) })}</p>
      ) : (
        <ChoiceCards
          value={picked}
          onValueChange={(id) => {
            setPicked(id);
            setError(null);
          }}
          label={t("wallets.attach.strategy")}
          columns={1}
          choices={choices.map((s) => ({ value: s.id, label: s.name, hint: t("wallets.attach.current", { label: labelOf(s.walletId) }) }))}
        />
      )}
      <Link
        to={`/strategies?new=1&wallet=${encodeURIComponent(wallet.id)}`}
        className="self-start text-sm font-medium text-foreground underline underline-offset-2"
      >
        {t("wallets.attach.newStrategy")}
      </Link>
      {error && <FieldError role="alert">{error}</FieldError>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button onClick={() => void attach()} disabled={!picked || save.isPending}>
          {save.isPending && <Spinner data-icon="inline-start" />}
          {t("wallets.attach.submit")}
        </Button>
      </div>
    </div>
  );
}
