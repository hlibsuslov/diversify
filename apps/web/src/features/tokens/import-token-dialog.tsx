import { useState } from "react";
import { FileInputIcon } from "lucide-react";
import { ChainLabel } from "@/components/common/chain-icon";
import { play } from "@/components/common/mascot-stage";
import { FORM_WINDOW, WindowForm, writingMood } from "@/components/common/window-form";
import { toast } from "sonner";
import type { ChainKey, Token } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useImportToken } from "@/hooks/use-tokens";
import { chainName, isValidAddress, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";

export function ImportTokenDialog({ defaultChain, onImported }: { defaultChain: ChainKey | undefined; onImported: (token: Token) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {/* In the section's toolbar: the name gives way to the icon where the row is too narrow for both buttons. */}
        <Button variant="outline" size="lg" title={t("tokens.import.trigger")}>
          <FileInputIcon />
          <span className="sr-only @xs:not-sr-only @2xl:sr-only @4xl:not-sr-only">{t("tokens.import.trigger")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className={FORM_WINDOW}>
        <ImportForm defaultChain={defaultChain} onImported={onImported} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function ImportForm({ defaultChain, onImported, onClose }: { defaultChain: ChainKey | undefined; onImported: (token: Token) => void; onClose: () => void }) {
  const t = useT();
  const [chain, setChain] = useState<ChainKey>(defaultChain ?? "ethereum");
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const importToken = useImportToken();

  async function submit() {
    const value = address.trim();
    if (!isValidAddress(chain, value)) return setError(t("tokens.import.invalid", { chain: chainName(chain) }));
    setError(null);
    try {
      const token = await importToken.mutateAsync({ chain, address: value });
      toast.success(t("tokens.import.imported", { symbol: token.symbol }), { description: t("tokens.import.importedDesc") });
      play("glad");
      onClose();
      onImported(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("tokens.import.failed"));
    }
  }

  return (
    <WindowForm
      mood={importToken.isPending ? "look" : writingMood(address)}
      title={t("tokens.import.title")}
      description={t("tokens.import.desc")}
      submitLabel={t("tokens.import.submit")}
      ready={Boolean(address.trim())}
      pending={importToken.isPending}
      onSubmit={submit}
      onCancel={onClose}
    >
      <FieldGroup>
        <Field data-invalid={Boolean(error) || undefined}>
          <FieldLabel htmlFor="import-address">{t("tokens.import.address")}</FieldLabel>
          <Input
            id="import-address"
            size="xl"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder={t("tokens.import.addressPlaceholder")}
            className="font-mono placeholder:font-sans"
            spellCheck={false}
            autoComplete="off"
            autoFocus
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "import-address-error" : undefined}
          />
          {error && <FieldError id="import-address-error">{error}</FieldError>}
        </Field>
        <Field>
          <FieldLabel htmlFor="import-chain">{t("tokens.import.chain")}</FieldLabel>
          <Select value={chain} onValueChange={(v) => setChain(v as ChainKey)}>
            <SelectTrigger id="import-chain" size="xl" className="w-full">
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
      </FieldGroup>
    </WindowForm>
  );
}
