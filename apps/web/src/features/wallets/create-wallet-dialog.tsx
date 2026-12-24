import { useState, type FormEvent, type ReactNode } from "react";
import { ChainLabel } from "@/components/common/chain-icon";
import { TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { WalletCreate, type ChainKey } from "@diversify/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/common/notice";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useVault } from "@/hooks/use-vault";
import { useCreateWallet } from "@/hooks/use-wallets";
import { Link } from "react-router";
import { chainName, isValidAddress, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT, type MessageKey } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";

type Mode = "derive" | "generate" | "import" | "watch";

const MODE_HELP: Record<Mode, MessageKey> = {
  derive: "wallets.create.helpDerive",
  generate: "wallets.create.helpGenerate",
  import: "wallets.create.helpImport",
  watch: "wallets.create.helpWatch",
};

const SUBMIT_LABEL: Record<Mode, MessageKey> = {
  derive: "wallets.create.submitDerive",
  generate: "wallets.create.submitGenerate",
  import: "wallets.create.submitImport",
  watch: "wallets.create.submitWatch",
};

/** `defaultChain` preselects the chain; `trigger` replaces the default "Add wallet" button. */
export function CreateWalletDialog({ defaultChain, trigger }: { defaultChain?: ChainKey | undefined; trigger?: ReactNode } = {}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const vault = useVault();
  const hasSeed = vault.data?.hasSeed ?? false;
  const [chosen, setChosen] = useState<Mode | null>(null);
  const mode: Mode = chosen ?? (hasSeed ? "derive" : "generate");
  const setMode = setChosen;
  const [chain, setChain] = useState<ChainKey>(defaultChain ?? "ethereum");
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<"deposit" | "vault">("deposit");
  const [privateKey, setPrivateKey] = useState("");
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useCreateWallet();

  function reset() {
    setLabel("");
    setPrivateKey("");
    setAddress("");
    setError(null);
    create.reset();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === "watch" && !isValidAddress(chain, address.trim())) {
      setError(t("wallets.create.invalidAddress", { chain: chainName(chain) }));
      return;
    }
    const base = { chain, label: label.trim(), role };
    const candidate =
      mode === "derive" || mode === "generate"
        ? { mode, ...base }
        : mode === "import"
          ? { mode, ...base, privateKey: privateKey.trim() }
          : { mode, ...base, address: address.trim() };
    const parsed = WalletCreate.safeParse(candidate);
    if (!parsed.success) {
      setError(serverText(parsed.error.issues[0]?.message) ?? t("wallets.create.checkForm"));
      return;
    }
    try {
      const wallet = await create.mutateAsync(parsed.data);
      toast.success(t("wallets.create.added", { label: wallet.label }), { description: wallet.address });
      setOpen(false);
      reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("wallets.create.failed"));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>{trigger ?? <Button>{t("wallets.create.add")}</Button>}</DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("wallets.create.add")}</DialogTitle>
          <DialogDescription>{t(MODE_HELP[mode])}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="flex min-w-0 flex-col gap-5" noValidate autoComplete="off">
          <SegmentedControl
            width="full"
            aria-label={t("wallets.create.add")}
            value={mode}
            onValueChange={(v) => {
              setMode(v as Mode);
              setError(null);
            }}
          >
            <SegmentedControlItem value="derive">{t("wallets.create.tabDerive")}</SegmentedControlItem>
            <SegmentedControlItem value="generate">{t("wallets.create.tabGenerate")}</SegmentedControlItem>
            <SegmentedControlItem value="import">{t("wallets.create.tabImport")}</SegmentedControlItem>
            <SegmentedControlItem value="watch">{t("wallets.create.tabWatch")}</SegmentedControlItem>
          </SegmentedControl>
          {mode === "derive" && !hasSeed && (
            <Notice
              title={t("wallets.create.noPhrase")}
              actions={
                <Button variant="link" asChild>
                  <Link to="/wallets/security" onClick={() => setOpen(false)}>
                    {t("wallets.create.createInSecurity")}
                  </Link>
                </Button>
              }
            />
          )}
          <FieldGroup>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="wallet-chain">{t("wallets.chainLabel")}</FieldLabel>
                <Select value={chain} onValueChange={(v) => setChain(v as ChainKey)}>
                  <SelectTrigger id="wallet-chain" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {ORDERED_CHAIN_KEYS.map((k) => (
                        <SelectItem key={k} value={k}>
                          <ChainLabel chain={k} short />
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="wallet-role">{t("wallets.create.role")}</FieldLabel>
                <Select value={role} onValueChange={(v) => setRole(v as "deposit" | "vault")}>
                  <SelectTrigger id="wallet-role" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="deposit">{t("wallets.create.roleDeposit")}</SelectItem>
                      <SelectItem value="vault">{t("wallets.create.roleVault")}</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="wallet-label">{t("wallets.create.label")}</FieldLabel>
              <Input
                id="wallet-label"
                value={label}
                maxLength={64}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t("wallets.create.labelPlaceholder")}
                autoComplete="off"
              />
            </Field>
            {mode === "import" && (
              <>
                <Alert variant="warning" icon={<TriangleAlertIcon />}>
                  <AlertTitle>{t("wallets.create.keyWarningTitle")}</AlertTitle>
                  <AlertDescription>{t("wallets.create.keyWarning")}</AlertDescription>
                </Alert>
                <Field>
                  <FieldLabel htmlFor="wallet-key">{t("wallets.create.privateKey")}</FieldLabel>
                  <Input
                    id="wallet-key"
                    type="password"
                    value={privateKey}
                    onChange={(e) => setPrivateKey(e.target.value)}
                    autoComplete="new-password"
                    spellCheck={false}
                    autoCapitalize="off"
                    data-1p-ignore
                    data-lpignore="true"
                    className="font-mono"
                  />
                  <FieldDescription>{t("wallets.create.privateKeyHelp")}</FieldDescription>
                </Field>
              </>
            )}
            {mode === "watch" && (
              <Field>
                <FieldLabel htmlFor="wallet-address">{t("wallets.create.address")}</FieldLabel>
                <Input
                  id="wallet-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                  className="font-mono"
                />
              </Field>
            )}
          </FieldGroup>
          {error && <FieldError role="alert">{error}</FieldError>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending || !label.trim() || (mode === "derive" && !hasSeed)}>
              {create.isPending && <Spinner data-icon="inline-start" />}
              {t(SUBMIT_LABEL[mode])}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
