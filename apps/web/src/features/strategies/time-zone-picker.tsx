import { useMemo, useState } from "react";
import { ChevronsUpDownIcon } from "lucide-react";
import { Mascot } from "@/components/common/mascot";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/lib/i18n";
import { viewerZone, zoneNames } from "./time-zones";

/** An IANA time zone by its name: the viewer's own and UTC first, then all this browser knows. */
export function TimeZonePicker({ id, value, onChange }: { id: string; value: string; onChange: (zone: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const zones = useMemo(() => zoneNames([value, viewerZone(), "UTC"]), [value]);
  return (
    // Modal: the window under it doesn't take the wheel and touches from the list.
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" className="w-full justify-between font-normal">
          <span className="truncate">{value.replaceAll("_", " ")}</span>
          <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-0">
        <Command>
          <CommandInput placeholder={t("strategies.calendar.findZone")} aria-label={t("strategies.calendar.findZone")} />
          <CommandList>
            <CommandEmpty className="flex flex-col items-center gap-1">
              <Mascot mood="look" live="once" className="size-14" />
              {t("strategies.calendar.noZone")}
            </CommandEmpty>
            <CommandGroup>
              {zones.map((zone) => (
                <CommandItem
                  key={zone}
                  value={zone.replaceAll("_", " ")}
                  data-checked={zone === value}
                  onSelect={() => {
                    onChange(zone);
                    setOpen(false);
                  }}
                >
                  {zone.replaceAll("_", " ")}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
