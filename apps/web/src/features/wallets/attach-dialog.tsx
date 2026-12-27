import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import type { Strategy, Wallet } from "@diversify/shared";
import { Mascot } from "@/components/common/mascot";
import type { Figure } from "@/components/common/mascot-play";
import { Modal } from "@/components/common/modal";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { RadioGroup } from "radix-ui";
import { CheckIcon, PlusIcon, ArrowRightIcon } from "lucide-react";
import { Address } from "@/components/common/address";
import { ChainIcon } from "@/components/common/chain-icon";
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
  return wallet ? <AttachForm key={wallet.id} wallet={wallet} {...rest} /> : null;
}

function AttachForm({ wallet, strategies, wallets, onClose }: Props & { wallet: Wallet }) {
  const t = useT();
  const [mood, setMood] = useState<Figure>("login");
  const save = useSaveStrategy();
  const [picked, setPicked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const choices = strategies.filter((s) => s.chain === wallet.chain);
  const selected = choices.find((s) => s.id === picked);
  const labelOf = (id: string) => wallets.find((w) => w.id === id)?.label ?? t("strategies.list.unknownWallet");

  async function attach() {
    const strategy = selected;
    if (!strategy) return;
    setError(null);
    setMood("connect");
    try {
      // The server refuses a strategy that already has deposits or trades: they belong to its address. Its message says so.
      await save.mutateAsync({ id: strategy.id, input: movedTo(strategy, wallet.id) });
      toast.success(t("wallets.attach.done", { name: strategy.name, label: wallet.label }));
      onClose();
    } catch (err) {
      setMood("sign");
      setError(err instanceof Error ? err.message : t("wallets.attach.failed"));
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      size="md"
      headerClassName="border-0"
      bodyClassName="pt-0"
      figure={<Mascot mood={mood} live className="size-14" />}
      title={t("wallets.attach.title", { label: wallet.label })}
      footerClassName="bg-transparent border-0 py-2.5"
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {choices.length > 0 && (
            <Button onClick={() => void attach()} disabled={!selected || save.isPending}>
              {save.isPending && <Spinner data-icon="inline-start" />}
              {t("wallets.attach.submit")}
            </Button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="rounded-xl bg-muted/60 p-3.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-2 font-semibold">
              <ChainIcon chain={wallet.chain} size={20} />
              {chainShortName(wallet.chain)}
            </span>
            <Address value={wallet.address} chain={wallet.chain} head={8} tail={6} className="ml-auto" />
          </div>
          <p className="mt-1.5 text-sm text-muted-foreground">{t("wallets.attach.desc")}</p>
        </div>
        <Link
          to={`/strategies?new=1&wallet=${encodeURIComponent(wallet.id)}`}
          className="flex items-center gap-2.5 rounded-xl bg-primary/5 px-3 py-3 font-medium text-link outline-none hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PlusIcon className="size-5 shrink-0" aria-hidden="true" />
          {t("wallets.attach.newStrategy")}
          <ArrowRightIcon className="ml-auto size-4 shrink-0" aria-hidden="true" />
        </Link>
        {choices.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("wallets.attach.none", { chain: chainShortName(wallet.chain) })}</p>
        ) : (
          <div>
            <h3 className="font-semibold">{t("wallets.attach.strategy")}</h3>
            <p className="mt-1 mb-2 text-sm text-muted-foreground">{t("wallets.attach.eligibility")}</p>
            <RadioGroup.Root
              aria-label={t("wallets.attach.strategy")}
              value={picked}
              disabled={save.isPending}
              onValueChange={(id) => {
                setPicked(id);
                setMood("sign");
                setError(null);
              }}
              className="flex flex-col gap-1"
            >
              {choices.map((s) => (
                <RadioGroup.Item
                  key={s.id}
                  value={s.id}
                  className="group flex items-center gap-3 rounded-xl px-3 py-2 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-primary/10"
                >
                  <span className="grid size-4 shrink-0 place-items-center rounded-full border border-muted-foreground/60 group-data-checked:border-primary group-data-checked:bg-primary">
                    <RadioGroup.Indicator>
                      <CheckIcon className="size-3 text-primary-foreground" aria-hidden="true" />
                    </RadioGroup.Indicator>
                  </span>
                  <span className="min-w-0 wrap-anywhere">
                    <span className="block font-medium">{s.name}</span>
                    <span className="block text-xs text-muted-foreground">{t("wallets.attach.current", { label: labelOf(s.walletId) })}</span>
                  </span>
                </RadioGroup.Item>
              ))}
            </RadioGroup.Root>
          </div>
        )}
        {error && <FieldError role="alert">{error}</FieldError>}
      </div>
    </Modal>
  );
}
