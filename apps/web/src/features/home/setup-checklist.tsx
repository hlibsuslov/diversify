import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type { AddressBookEntry } from "@diversify/shared";
import { useAddressBook } from "@/hooks/use-address-book";
import { useVault } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { getSetupFlag } from "@/features/auth/setup-flag";
import { AddDestinationDialog } from "@/features/wallets/add-destination-dialog";
import { SeedFlowDialog, type SeedFlowMode } from "@/features/wallets/security/seed-flow-dialog";

const ROW =
  "-mx-2 flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground";

function Item({ children, to, onClick }: { children: ReactNode; to?: string; onClick?: () => void }) {
  const content = (
    <>
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
      {children}
    </>
  );
  return (
    <li>
      {to ? (
        <Link to={to} className={ROW}>
          {content}
        </Link>
      ) : (
        <button type="button" onClick={onClick} className={cn(ROW, "text-left")}>
          {content}
        </button>
      )}
    </li>
  );
}

/** What is left of setup, as a few quiet lines with a dot. Nothing renders once there is nothing left. */
export function SetupChecklist() {
  const t = useT();
  const vault = useVault();
  const book = useAddressBook();
  const [seedFlow, setSeedFlow] = useState<SeedFlowMode | null>(null);
  const [adding, setAdding] = useState(false);
  const [skippedDestinations] = useState(() => getSetupFlag("no-destinations"));
  const v = vault.data;
  const entries: AddressBookEntry[] | undefined = book.data;

  const noPhrase = Boolean(v) && !v?.hasSeed;
  const unbacked = Boolean(v?.hasSeed) && !v?.seedBackedUp;
  const noDestination = entries?.length === 0 && !skippedDestinations;

  return (
    <>
      {(noPhrase || unbacked || noDestination) && (
        <ul aria-label={t("home.checklist.label")} className="flex flex-col items-start">
          {noPhrase && <Item to="/wallets/security">{t("account.createPhrase")}</Item>}
          {unbacked && <Item onClick={() => setSeedFlow("backup")}>{t("account.backUpPhrase")}</Item>}
          {noDestination && <Item onClick={() => setAdding(true)}>{t("home.checklist.addDestination")}</Item>}
        </ul>
      )}
      <SeedFlowDialog mode={seedFlow} onClose={() => setSeedFlow(null)} />
      <AddDestinationDialog open={adding} onOpenChange={setAdding} />
    </>
  );
}
