import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ChevronRightIcon } from "lucide-react";
import type { AddressBookEntry } from "@diversify/shared";
import { Surface } from "@/components/common/section";
import { useAddressBook } from "@/hooks/use-address-book";
import { useVault } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { getSetupFlag } from "@/features/auth/setup-flag";
import { AddDestinationDialog } from "@/features/wallets/add-destination-dialog";
import { SeedFlowDialog, type SeedFlowMode } from "@/features/wallets/security/seed-flow-dialog";

const ROW =
  "flex w-full min-h-12 items-center gap-3 px-4 py-2.5 text-left text-sm transition-colors outline-none hover:bg-muted/50 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset sm:px-5";

function Item({ children, to, onClick }: { children: ReactNode; to?: string; onClick?: () => void }) {
  const content = (
    <>
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="min-w-0 flex-1">{children}</span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </>
  );
  return (
    <li>
      {to ? (
        <Link to={to} className={ROW}>
          {content}
        </Link>
      ) : (
        <button type="button" onClick={onClick} className={ROW}>
          {content}
        </button>
      )}
    </li>
  );
}

/** What is left of setup: a titled surface with one row per step (dot, label, chevron). Nothing renders once there is nothing left. */
export function SetupChecklist() {
  const t = useT();
  const vault = useVault();
  const book = useAddressBook();
  const titleId = useId();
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
        <Surface className="overflow-hidden">
          <h2 id={titleId} className="px-4 pt-4 pb-2 text-base font-semibold tracking-tight sm:px-5">
            {t("home.checklist.label")}
          </h2>
          <ul aria-labelledby={titleId} className="divide-y divide-border/70 border-t border-border/70">
            {noPhrase && <Item to="/wallets/security">{t("account.createPhrase")}</Item>}
            {unbacked && <Item onClick={() => setSeedFlow("backup")}>{t("account.backUpPhrase")}</Item>}
            {noDestination && <Item onClick={() => setAdding(true)}>{t("home.checklist.addDestination")}</Item>}
          </ul>
        </Surface>
      )}
      <SeedFlowDialog mode={seedFlow} onClose={() => setSeedFlow(null)} />
      <AddDestinationDialog open={adding} onOpenChange={setAdding} />
    </>
  );
}
