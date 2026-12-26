import { useState, type FormEvent } from "react";
import { FileInputIcon } from "lucide-react";
import { ChainLabel } from "@/components/common/chain-icon";
import { toast } from "sonner";
import type { ChainKey, Token } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useImportToken } from "@/hooks/use-tokens";
import { chainName, isValidAddress, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";

export function ImportTokenDialog({ defaultChain, onImported }: { defaultChain: ChainKey | undefined; onImported: (token: Token) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [chain, setChain] = useState<ChainKey>(defaultChain ?? "ethereum");
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const importToken = useImportToken();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = address.trim();
    if (!isValidAddress(chain, value)) {
      setError(t("tokens.import.invalid", { chain: chainName(chain) }));
      return;
    }
    setError(null);
    try {
      const token = await importToken.mutateAsync({ chain, address: value });
      toast.success(t("tokens.import.imported", { symbol: token.symbol }), { description: t("tokens.import.importedDesc") });
      setOpen(false);
      setAddress("");
      onImported(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("tokens.import.failed"));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && defaultChain) setChain(defaultChain);
        if (!next) setError(null);
      }}
    >
      <DialogTrigger asChild>
        {/* In the section's toolbar: the name gives way to the icon where the row is too narrow for both buttons. */}
        <Button variant="outline" size="lg" title={t("tokens.import.trigger")}>
          <FileInputIcon />
          <span className="sr-only @xs:not-sr-only @2xl:sr-only @4xl:not-sr-only">{t("tokens.import.trigger")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("tokens.import.title")}</DialogTitle>
          <DialogDescription>{t("tokens.import.desc")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="import-chain">{t("tokens.import.chain")}</FieldLabel>
              <Select value={chain} onValueChange={(v) => setChain(v as ChainKey)}>
                <SelectTrigger id="import-chain" className="w-full">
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
            <Field data-invalid={Boolean(error) || undefined}>
              <FieldLabel htmlFor="import-address">{t("tokens.import.address")}</FieldLabel>
              <Input
                id="import-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="font-mono"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={Boolean(error)}
              />
              <FieldDescription>{t("tokens.import.addressHelp")}</FieldDescription>
              {error && <FieldError>{error}</FieldError>}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!address.trim() || importToken.isPending}>
              {importToken.isPending && <Spinner data-icon="inline-start" />}
              {t("tokens.import.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
