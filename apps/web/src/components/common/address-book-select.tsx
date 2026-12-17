import { useState } from "react";
import { PlusIcon } from "lucide-react";
import type { ChainKey } from "@diversify/shared";
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { AddDestinationDialog } from "@/features/wallets/add-destination-dialog";
import { useAddressBook } from "@/hooks/use-address-book";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";

const ADD = "__add__";

interface Props {
  chain: ChainKey | undefined;
  /** Address (as stored in the book). */
  value: string;
  onChange: (address: string) => void;
  id?: string;
  invalid?: boolean;
  placeholder?: string;
}

/** Destination picker: only addresses from the address book, with an inline way to add one. */
export function AddressBookSelect({ chain, value, onChange, id, invalid, placeholder }: Props) {
  const t = useT();
  const book = useAddressBook();
  const [adding, setAdding] = useState(false);
  const entries = (book.data ?? []).filter((e) => e.chain === chain);
  const selected = entries.find((e) => e.address.toLowerCase() === value.toLowerCase());

  return (
    <>
      <Select value={selected?.address ?? ""} onValueChange={(v) => (v === ADD ? setAdding(true) : onChange(v))} disabled={!chain}>
        <SelectTrigger id={id} className="w-full" aria-invalid={invalid || undefined}>
          <SelectValue
            placeholder={
              !chain
                ? t("pickers.chooseWalletFirst")
                : book.isPending
                  ? t("pickers.loadingAddressBook")
                  : entries.length === 0
                    ? t("pickers.noDestinationsOnChain")
                    : (placeholder ?? t("pickers.chooseDestination"))
            }
          >
            {selected && (
              <span className="flex min-w-0 items-center gap-2">
                <DestinationAvatar label={selected.label} icon={selected.icon} size="xs" />
                <span className="truncate font-medium">{selected.label}</span>
                <span className="font-mono text-xs text-muted-foreground">{shortMiddle(selected.address, 6, 4)}</span>
              </span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {entries.map((e) => (
              <SelectItem key={e.id} value={e.address}>
                <span className="flex items-center gap-2">
                  <DestinationAvatar label={e.label} icon={e.icon} size="sm" />
                  <span className="font-medium">{e.label}</span>
                  <span className="font-mono text-xs text-muted-foreground">{shortMiddle(e.address, 6, 4)}</span>
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
          {entries.length > 0 && <SelectSeparator />}
          <SelectGroup>
            <SelectItem value={ADD}>
              <span className="flex items-center gap-2">
                <PlusIcon className="size-4" aria-hidden="true" />
                {t("pickers.addDestination")}
              </span>
            </SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      <AddDestinationDialog open={adding} onOpenChange={setAdding} chain={chain} onAdded={(e) => onChange(e.address)} />
    </>
  );
}
