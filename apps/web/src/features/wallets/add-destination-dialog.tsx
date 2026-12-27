import { useState } from "react";
import { CheckCircle2Icon, CircleAlertIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { AddressBookCreate, CHAINS, type AddressBookEntry, type ChainKey, type DestinationIcon } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChainLabel } from "@/components/common/chain-icon";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { play } from "@/components/common/mascot-stage";
import { isWrongPassword } from "@/components/common/secret-header";
import { FORM_WINDOW, WindowForm, writingMood } from "@/components/common/window-form";
import { useCreateAddress } from "@/hooks/use-address-book";
import { checkAddress } from "@/lib/address-check";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { DestinationIconEditor } from "./destination-icon-picker";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Preselects (and locks) the chain, for forms that already know it. */
  chain?: ChainKey | undefined;
  onAdded?: (entry: AddressBookEntry) => void;
}

export function AddDestinationDialog({ open, onOpenChange, chain, onAdded }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={FORM_WINDOW}>
        <DestinationForm fixedChain={chain} onClose={() => onOpenChange(false)} onAdded={onAdded} />
      </DialogContent>
    </Dialog>
  );
}

function DestinationForm({ fixedChain, onClose, onAdded }: { fixedChain: ChainKey | undefined; onClose: () => void; onAdded: Props["onAdded"] }) {
  const t = useT();
  const create = useCreateAddress();
  const [chain, setChain] = useState<ChainKey>(fixedChain ?? "ethereum");
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [icon, setIcon] = useState<DestinationIcon | null>(null);
  const [error, setError] = useState<string | null>(null);

  const value = address.trim();
  const check = checkAddress(chain, value);
  const valid = check !== null && check.level !== "error";
  const last4 = value.slice(-4);
  // Solana addresses are case-sensitive; EVM ones are not.
  const confirmed = valid && (CHAINS[chain].kind === "solana" ? confirm.trim() === last4 : confirm.trim().toLowerCase() === last4.toLowerCase());
  const wrongPassword = isWrongPassword(create.error);

  async function submit() {
    const parsed = AddressBookCreate.safeParse({ chain, label: label.trim(), address: value, password, ...(icon ? { icon } : {}) });
    if (!parsed.success) return setError(serverText(parsed.error.issues[0]?.message) ?? t("strategies.errors.checkForm"));
    setError(null);
    try {
      const entry = await create.mutateAsync(parsed.data);
      toast.success(t("wallets.addDest.added", { label: entry.label }));
      play("glad");
      onAdded?.(entry);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("wallets.addDest.failed"));
    }
  }

  return (
    <WindowForm
      mood={writingMood(label + address, password)}
      refused={wrongPassword}
      title={t("wallets.addDest.title")}
      description={t("wallets.addDest.desc")}
      error={wrongPassword ? null : error}
      submitLabel={t("common.add")}
      ready={Boolean(label.trim() && confirmed && password)}
      pending={create.isPending}
      onSubmit={submit}
      onCancel={onClose}
    >
      <FieldGroup>
        <NameField label={label} onLabel={setLabel} icon={icon} onIcon={setIcon} />
        <ChainField
          chain={chain}
          fixed={Boolean(fixedChain)}
          onChange={(next) => {
            setChain(next);
            setConfirm("");
          }}
        />
        <AddressField
          address={address}
          check={check}
          onChange={(next) => {
            setAddress(next);
            setConfirm("");
          }}
        />
        {valid && (
          <Field>
            <FieldLabel htmlFor="dest-confirm">{t("wallets.addDest.confirmLabel")}</FieldLabel>
            <div className="flex items-center gap-3">
              <Input
                id="dest-confirm"
                size="xl"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                maxLength={4}
                className="w-24 shrink-0 font-mono"
                autoComplete="off"
                spellCheck={false}
                placeholder="····"
              />
              <p className="min-w-0 font-mono text-xs break-all text-muted-foreground">
                {value.slice(0, -4)}
                <strong className="text-foreground">{last4}</strong>
              </p>
            </div>
          </Field>
        )}
        {confirmed && (
          <Field data-invalid={wrongPassword || undefined}>
            <FieldLabel htmlFor="dest-password">{t("wallets.addDest.password")}</FieldLabel>
            <Input
              id="dest-password"
              size="xl"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              aria-invalid={wrongPassword}
              aria-describedby="dest-password-help"
            />
            {wrongPassword ? (
              <FieldError id="dest-password-help">{error}</FieldError>
            ) : (
              <FieldDescription id="dest-password-help">{t("wallets.addDest.tip")}</FieldDescription>
            )}
          </Field>
        )}
      </FieldGroup>
    </WindowForm>
  );
}

/** The name with the icon it gets, which is a letter of it until another is chosen. */
function NameField({
  label,
  onLabel,
  icon,
  onIcon,
}: {
  label: string;
  onLabel: (label: string) => void;
  icon: DestinationIcon | null;
  onIcon: (icon: DestinationIcon | null) => void;
}) {
  const t = useT();
  const name = label.trim();
  return (
    <Field>
      <FieldLabel htmlFor="dest-label">{t("wallets.addDest.name")}</FieldLabel>
      <div className="flex items-center gap-2">
        <DestinationIconEditor label={name} icon={icon} onSave={onIcon} saveLabel={t("common.done")}>
          <Button
            type="button"
            variant="ghost"
            className="size-control-form shrink-0 p-0"
            aria-label={name ? t("wallets.destIcon.change", { label: name }) : t("wallets.destIcon.label")}
          >
            <DestinationAvatar label={name || "?"} icon={icon} size="lg" />
          </Button>
        </DestinationIconEditor>
        <Input
          id="dest-label"
          size="xl"
          value={label}
          maxLength={64}
          onChange={(e) => onLabel(e.target.value)}
          placeholder={t("wallets.addDest.namePlaceholder")}
          autoComplete="off"
          autoFocus
        />
      </div>
    </Field>
  );
}

function ChainField({ chain, fixed, onChange }: { chain: ChainKey; fixed: boolean; onChange: (chain: ChainKey) => void }) {
  const t = useT();
  return (
    <Field>
      <FieldLabel htmlFor="dest-chain">{t("wallets.addDest.chain")}</FieldLabel>
      <Select value={chain} onValueChange={(v) => onChange(v as ChainKey)} disabled={fixed}>
        <SelectTrigger id="dest-chain" size="xl" className="w-full">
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
  );
}

const CHECK = {
  ok: { icon: CheckCircle2Icon, tone: "text-success" },
  warn: { icon: TriangleAlertIcon, tone: "text-warning" },
  error: { icon: CircleAlertIcon, tone: "text-danger" },
} as const;

function AddressField({ address, check, onChange }: { address: string; check: ReturnType<typeof checkAddress>; onChange: (address: string) => void }) {
  const t = useT();
  const invalid = check?.level === "error";
  const Icon = check && CHECK[check.level].icon;
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor="dest-address">{t("wallets.addDest.address")}</FieldLabel>
      <Input
        id="dest-address"
        size="xl"
        value={address}
        onChange={(e) => onChange(e.target.value)}
        className="font-mono"
        spellCheck={false}
        autoComplete="off"
        aria-invalid={invalid}
        aria-describedby="dest-check"
      />
      <p id="dest-check" className={cn("flex items-start gap-1.5 text-sm", check ? CHECK[check.level].tone : "text-muted-foreground")} aria-live="polite">
        {Icon && <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
        {check ? check.message : t("wallets.addDest.pasteFull")}
      </p>
    </Field>
  );
}
