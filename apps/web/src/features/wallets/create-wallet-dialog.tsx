import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { WalletCreate, type ChainKey } from "@diversify/shared";
import { ChainLabel } from "@/components/common/chain-icon";
import { play } from "@/components/common/mascot-stage";
import { Notice } from "@/components/common/notice";
import { FORM_WINDOW, WindowForm, writingMood } from "@/components/common/window-form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useVault } from "@/hooks/use-vault";
import { useCreateWallet } from "@/hooks/use-wallets";
import { chainName, isValidAddress, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT, type MessageKey } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";

type Mode = "derive" | "generate" | "import" | "watch";
type Role = "deposit" | "vault";

const MODES: Record<Mode, { tab: MessageKey; help: MessageKey; submit: MessageKey }> = {
  derive: { tab: "wallets.create.tabDerive", help: "wallets.create.helpDerive", submit: "wallets.create.submitDerive" },
  generate: { tab: "wallets.create.tabGenerate", help: "wallets.create.helpGenerate", submit: "wallets.create.submitGenerate" },
  import: { tab: "wallets.create.tabImport", help: "wallets.create.helpImport", submit: "wallets.create.submitImport" },
  watch: { tab: "wallets.create.tabWatch", help: "wallets.create.helpWatch", submit: "wallets.create.submitWatch" },
};

/** `defaultChain` preselects the chain; `trigger` replaces the default "Add wallet" button. */
export function CreateWalletDialog({ defaultChain, trigger }: { defaultChain?: ChainKey | undefined; trigger?: ReactNode } = {}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger ?? <Button>{t("wallets.create.add")}</Button>}</DialogTrigger>
      <DialogContent className={FORM_WINDOW}>
        <CreateForm defaultChain={defaultChain} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function CreateForm({ defaultChain, onClose }: { defaultChain: ChainKey | undefined; onClose: () => void }) {
  const t = useT();
  const hasSeed = useVault().data?.hasSeed ?? false;
  const [chosen, setChosen] = useState<Mode | null>(null);
  const mode: Mode = chosen ?? (hasSeed ? "derive" : "generate");
  const [chain, setChain] = useState<ChainKey>(defaultChain ?? "ethereum");
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<Role>("deposit");
  /** The private key to import, or the address to watch. */
  const [origin, setOrigin] = useState("");
  /** Under the key or the address when it is about that, else over the buttons. */
  const [error, setError] = useState<{ about: "origin" | "form"; text: string } | null>(null);
  const create = useCreateWallet();
  const asksOrigin = mode === "import" || mode === "watch";

  async function submit() {
    const about = asksOrigin ? "origin" : "form";
    const value = origin.trim();
    if (mode === "watch" && !isValidAddress(chain, value)) return setError({ about, text: t("wallets.create.invalidAddress", { chain: chainName(chain) }) });
    const parsed = WalletCreate.safeParse({
      mode,
      chain,
      label: label.trim(),
      role,
      ...(mode === "import" && { privateKey: value }),
      ...(mode === "watch" && { address: value }),
    });
    if (!parsed.success) return setError({ about, text: serverText(parsed.error.issues[0]?.message) ?? t("wallets.create.checkForm") });
    setError(null);
    try {
      const wallet = await create.mutateAsync(parsed.data);
      toast.success(t("wallets.create.added", { label: wallet.label }), { description: wallet.address });
      play("glad");
      onClose();
    } catch (err) {
      setError({ about: "form", text: err instanceof Error ? err.message : t("wallets.create.failed") });
    }
  }

  return (
    <WindowForm
      mood={writingMood(label, mode === "import" ? origin : "")}
      title={t("wallets.create.add")}
      description={t(MODES[mode].help)}
      error={error?.about === "form" ? error.text : null}
      submitLabel={t(MODES[mode].submit)}
      ready={Boolean(label.trim()) && (!asksOrigin || Boolean(origin.trim())) && (mode !== "derive" || hasSeed)}
      pending={create.isPending}
      onSubmit={submit}
      onCancel={onClose}
    >
      <SegmentedControl
        width="full"
        aria-label={t("wallets.create.add")}
        value={mode}
        onValueChange={(next) => {
          setChosen(next as Mode);
          setOrigin("");
          setError(null);
        }}
      >
        {Object.entries(MODES).map(([value, { tab }]) => (
          <SegmentedControlItem key={value} value={value}>
            {t(tab)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      {mode === "derive" && !hasSeed && (
        <Notice
          title={t("wallets.create.noPhrase")}
          actions={
            <Button variant="link" asChild>
              <Link to="/wallets/security" onClick={onClose}>
                {t("wallets.create.createInSecurity")}
              </Link>
            </Button>
          }
        />
      )}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="wallet-label">{t("wallets.create.label")}</FieldLabel>
          <Input
            id="wallet-label"
            size="xl"
            value={label}
            maxLength={64}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t("wallets.create.labelPlaceholder")}
            autoComplete="off"
            autoFocus
          />
        </Field>
        <PlaceFields chain={chain} onChain={setChain} role={role} onRole={setRole} />
        {mode === "import" && <KeyField value={origin} onChange={setOrigin} error={error?.about === "origin" ? error.text : null} />}
        {mode === "watch" && <AddressField value={origin} onChange={setOrigin} error={error?.about === "origin" ? error.text : null} />}
      </FieldGroup>
    </WindowForm>
  );
}

/** The chain it is on and what it is for. */
function PlaceFields({ chain, onChain, role, onRole }: { chain: ChainKey; onChain: (chain: ChainKey) => void; role: Role; onRole: (role: Role) => void }) {
  const t = useT();
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor="wallet-chain">{t("wallets.chainLabel")}</FieldLabel>
        <Select value={chain} onValueChange={(v) => onChain(v as ChainKey)}>
          <SelectTrigger id="wallet-chain" size="xl" className="w-full">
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
        <Select value={role} onValueChange={(v) => onRole(v as Role)}>
          <SelectTrigger id="wallet-role" size="xl" className="w-full">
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
  );
}

type OriginProps = { value: string; onChange: (value: string) => void; error: string | null };

function KeyField({ value, onChange, error }: OriginProps) {
  const t = useT();
  return (
    <>
      <Alert variant="warning" icon={<TriangleAlertIcon />}>
        <AlertDescription>{t("wallets.create.keyWarning")}</AlertDescription>
      </Alert>
      <Field data-invalid={error !== null || undefined}>
        <FieldLabel htmlFor="wallet-key">{t("wallets.create.privateKey")}</FieldLabel>
        <Input
          id="wallet-key"
          size="xl"
          type="password"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="new-password"
          spellCheck={false}
          autoCapitalize="off"
          data-1p-ignore
          data-lpignore="true"
          className="font-mono"
          aria-invalid={error !== null}
          aria-describedby="wallet-key-help"
        />
        {error ? (
          <FieldError id="wallet-key-help">{error}</FieldError>
        ) : (
          <FieldDescription id="wallet-key-help">{t("wallets.create.privateKeyHelp")}</FieldDescription>
        )}
      </Field>
    </>
  );
}

function AddressField({ value, onChange, error }: OriginProps) {
  const t = useT();
  return (
    <Field data-invalid={error !== null || undefined}>
      <FieldLabel htmlFor="wallet-address">{t("wallets.create.address")}</FieldLabel>
      <Input
        id="wallet-address"
        size="xl"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        autoComplete="off"
        className="font-mono"
        aria-invalid={error !== null}
        aria-describedby={error ? "wallet-address-error" : undefined}
      />
      {error && <FieldError id="wallet-address-error">{error}</FieldError>}
    </Field>
  );
}
