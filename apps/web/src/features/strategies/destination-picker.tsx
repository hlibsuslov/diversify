import { useRef, useState } from "react";
import { PlusIcon } from "lucide-react";
import type { ChainKey } from "@diversify/shared";
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AddDestinationDialog } from "@/features/wallets/add-destination-dialog";
import { chainShortName } from "@/features/wallets/chain-names";
import { useAddressBook } from "@/hooks/use-address-book";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { DestinationMark } from "./destination-mark";

const ADD = "__add__";
/** The saved address of a strategy that is not (or no longer) in the address book: still shown, never silently replaced. */
const KEPT = "__kept__";

interface Props {
  id: string;
  chain: ChainKey | undefined;
  /** The address purchases go to; blank until the person picks one. */
  value: string;
  onChange: (address: string) => void;
  invalid?: boolean;
  describedBy?: string | undefined;
}

/**
 * Where purchases are sent: the address book of the strategy's chain, each entry with its mark, name and short address, and
 * "Add new address" at the end, which opens the checked add dialog locked to that chain and picks the new entry. Nothing is
 * picked for the person.
 */
export function DestinationPicker({ id, chain, value, onChange, invalid, describedBy }: Props) {
  const t = useT();
  const book = useAddressBook();
  const [adding, setAdding] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const entries = (book.data ?? []).filter((e) => e.chain === chain);
  const selected = entries.find((e) => e.address.toLowerCase() === value.trim().toLowerCase());
  const kept = !selected && value.trim() !== "" ? value.trim() : null;
  const placeholder = !chain
    ? t("pickers.chooseWalletFirst")
    : book.isPending
      ? t("pickers.loadingAddressBook")
      : entries.length === 0
        ? t("strategies.destination.noneOnChain", { chain: chainShortName(chain) })
        : t("strategies.destination.choose");

  const closeAdding = (open: boolean) => {
    setAdding(open);
    // The add dialog has no trigger of its own: focus comes back to the picker.
    if (!open) requestAnimationFrame(() => trigger.current?.focus());
  };

  return (
    <>
      <Select
        value={selected?.address ?? (kept ? KEPT : "")}
        onValueChange={(v) => (v === ADD ? setAdding(true) : v !== KEPT && onChange(v))}
        disabled={!chain}
      >
        <SelectTrigger ref={trigger} id={id} size="xl" className="w-full" aria-invalid={invalid || undefined} aria-describedby={describedBy}>
          <SelectValue placeholder={placeholder}>
            {selected ? (
              <span className="flex min-w-0 items-center gap-2.5">
                <DestinationAvatar label={selected.label} icon={selected.icon} size="sm" />
                <span className="truncate font-medium">{selected.label}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">{shortMiddle(selected.address, 6, 4)}</span>
              </span>
            ) : kept ? (
              <span className="flex min-w-0 items-center gap-2.5">
                <DestinationMark label="#" />
                <span className="truncate font-mono text-sm">{shortMiddle(kept, 8, 6)}</span>
              </span>
            ) : null}
          </SelectValue>
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {(entries.length > 0 || kept) && (
            <SelectGroup>
              {kept && (
                <SelectItem value={KEPT}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <DestinationMark label="#" />
                    <span className="truncate font-mono text-sm">{shortMiddle(kept, 8, 6)}</span>
                  </span>
                </SelectItem>
              )}
              {entries.map((e) => (
                <SelectItem key={e.id} value={e.address}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <DestinationAvatar label={e.label} icon={e.icon} size="sm" />
                    <span className="truncate font-medium">{e.label}</span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">{shortMiddle(e.address, 6, 4)}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          )}
          {(entries.length > 0 || kept) && <SelectSeparator />}
          <SelectGroup>
            <SelectItem value={ADD}>
              <span className="flex items-center gap-2.5">
                <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full border border-dashed">
                  <PlusIcon className="size-3.5" />
                </span>
                {t("strategies.destination.addNew")}
              </span>
            </SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      <AddDestinationDialog open={adding} onOpenChange={closeAdding} chain={chain} onAdded={(e) => onChange(e.address)} />
    </>
  );
}
