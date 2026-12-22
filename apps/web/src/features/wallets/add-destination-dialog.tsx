import { useState, type FormEvent } from "react";
import { CheckCircle2Icon, CircleAlertIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { AddressBookCreate, CHAINS, type AddressBookEntry, type ChainKey, type DestinationIcon } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ChainLabel } from "@/components/common/chain-icon";
import { DestinationAvatar } from "@/components/common/destination-avatar";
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

export function AddDestinationDialog({ open, onOpenChange, chain: fixedChain, onAdded }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        {open && <Form fixedChain={fixedChain} onClose={() => onOpenChange(false)} onAdded={onAdded} />}
      </DialogContent>
    </Dialog>
  );
}

const TONE = { ok: "text-success", warn: "text-warning", error: "text-danger" } as const;

function Form({ fixedChain, onClose, onAdded }: { fixedChain: ChainKey | undefined; onClose: () => void; onAdded: Props["onAdded"] }) {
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

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!confirmed) return;
    const parsed = AddressBookCreate.safeParse({ chain, label: label.trim(), address: value, password, ...(icon ? { icon } : {}) });
    if (!parsed.success) return setError(serverText(parsed.error.issues[0]?.message) ?? t("strategies.errors.checkForm"));
    setError(null);
    try {
      const entry = await create.mutateAsync(parsed.data);
      toast.success(t("wallets.addDest.added", { label: entry.label }));
      onAdded?.(entry);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("wallets.addDest.failed"));
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("wallets.addDest.title")}</DialogTitle>
        <DialogDescription>{t("wallets.addDest.desc")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
        <FieldGroup>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="dest-chain">{t("wallets.addDest.chain")}</FieldLabel>
              <Select
                value={chain}
                onValueChange={(v) => {
                  setChain(v as ChainKey);
                  setConfirm("");
                }}
                disabled={Boolean(fixedChain)}
              >
                <SelectTrigger id="dest-chain" className="w-full">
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
              <FieldLabel htmlFor="dest-label">{t("wallets.addDest.name")}</FieldLabel>
              <div className="flex items-center gap-2">
                <DestinationIconEditor label={label.trim()} icon={icon} onSave={setIcon} saveLabel={t("common.done")}>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="shrink-0"
                    aria-label={label.trim() ? t("wallets.destIcon.change", { label: label.trim() }) : t("wallets.destIcon.label")}
                  >
                    <DestinationAvatar label={label.trim() || "?"} icon={icon} size="sm" />
                  </Button>
                </DestinationIconEditor>
                <Input
                  id="dest-label"
                  value={label}
                  maxLength={64}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder={t("wallets.addDest.namePlaceholder")}
                  autoComplete="off"
                />
              </div>
            </Field>
          </div>
          <Field data-invalid={check?.level === "error" || undefined}>
            <FieldLabel htmlFor="dest-address">{t("wallets.addDest.address")}</FieldLabel>
            <Input
              id="dest-address"
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                setConfirm("");
              }}
              className="font-mono"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={check?.level === "error"}
              aria-describedby="dest-check"
            />
            <p id="dest-check" className={cn("flex items-start gap-1.5 text-xs", check ? TONE[check.level] : "text-muted-foreground")} aria-live="polite">
              {check ? (
                <>
                  {check.level === "ok" ? (
                    <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0" />
                  ) : check.level === "warn" ? (
                    <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                  ) : (
                    <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                  )}
                  {check.message}
                </>
              ) : (
                t("wallets.addDest.pasteFull")
              )}
            </p>
          </Field>
          {valid && (
            <Field>
              <FieldLabel htmlFor="dest-confirm">{t("wallets.addDest.confirmLabel")}</FieldLabel>
              <p className="rounded-md bg-muted px-3 py-2 font-mono text-xs break-all">
                {value.slice(0, -4)}
                <strong className="text-foreground">{last4}</strong>
              </p>
              <Input
                id="dest-confirm"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                maxLength={4}
                className="w-28 font-mono"
                autoComplete="off"
                spellCheck={false}
                placeholder="····"
              />
              <FieldDescription>{t("wallets.addDest.tip")}</FieldDescription>
            </Field>
          )}
          {confirmed && (
            <Field>
              <FieldLabel htmlFor="dest-password">{t("wallets.addDest.password")}</FieldLabel>
              <Input id="dest-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
              <FieldDescription>{t("wallets.addDest.passwordHelp")}</FieldDescription>
            </Field>
          )}
        </FieldGroup>
        {error && <FieldError role="alert">{error}</FieldError>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!label.trim() || !confirmed || !password || create.isPending}>
            {create.isPending && <Spinner data-icon="inline-start" />}
            {t("wallets.addDest.title")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
