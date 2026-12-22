import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ChevronRightIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { AddressBookEntry } from "@diversify/shared";
import { useAddressBook } from "@/hooks/use-address-book";
import { useVault } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { getSetupFlag, setSetupFlag } from "@/features/auth/setup-flag";
import { AddDestinationDialog } from "@/features/wallets/add-destination-dialog";
import { SeedFlowDialog, type SeedFlowMode } from "@/features/wallets/security/seed-flow-dialog";

const ROW =
  "flex w-full min-h-10 items-center gap-3 px-1 py-2 text-left text-sm transition-colors outline-none hover:bg-muted/50 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset";

/** `onDismiss`: for a step that is optional, a button that takes it off the list. */
function Item({ children, to, onClick, onDismiss }: { children: ReactNode; to?: string; onClick?: () => void; onDismiss?: () => void }) {
  const t = useT();
  const content = (
    <>
      <TriangleAlertIcon aria-hidden="true" className="size-[17px] shrink-0 text-warning" />
      <span className="min-w-0 flex-1">{children}</span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </>
  );
  return (
    <li className="flex items-center">
      {to ? (
        <Link to={to} className={ROW}>
          {content}
        </Link>
      ) : (
        <button type="button" onClick={onClick} className={ROW}>
          {content}
        </button>
      )}
      {onDismiss && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 text-muted-foreground"
          aria-label={t("home.checklist.skipDestination")}
          onClick={onDismiss}
        >
          <XIcon />
        </Button>
      )}
    </li>
  );
}

/** What is left of setup, one row per step. */
export function SetupChecklist() {
  const t = useT();
  const vault = useVault();
  const book = useAddressBook();
  const titleId = useId();
  const [seedFlow, setSeedFlow] = useState<SeedFlowMode | null>(null);
  const [adding, setAdding] = useState(false);
  const [skippedDestinations, setSkippedDestinations] = useState(() => getSetupFlag("no-destinations"));
  const v = vault.data;
  const entries: AddressBookEntry[] | undefined = book.data;

  const noPhrase = Boolean(v) && !v?.hasSeed;
  const unbacked = Boolean(v?.hasSeed) && !v?.seedBackedUp;
  const noDestination = entries?.length === 0 && !skippedDestinations;

  return (
    <>
      {(noPhrase || unbacked || noDestination) && (
        <div className="min-w-0">
          <h2 id={titleId} className="px-1 pb-2 text-base font-semibold tracking-tight">
            {t("home.checklist.label")}
          </h2>
          <ul aria-labelledby={titleId} className="divide-y divide-border/70">
            {noPhrase && <Item to="/wallets/security">{t("account.createPhrase")}</Item>}
            {unbacked && <Item onClick={() => setSeedFlow("backup")}>{t("account.backUpPhrase")}</Item>}
            {noDestination && (
              <Item
                onClick={() => setAdding(true)}
                onDismiss={() => {
                  setSetupFlag("no-destinations");
                  setSkippedDestinations(true);
                }}
              >
                {t("home.checklist.addDestination")}
              </Item>
            )}
          </ul>
        </div>
      )}
      <SeedFlowDialog mode={seedFlow} onClose={() => setSeedFlow(null)} />
      <AddDestinationDialog open={adding} onOpenChange={setAdding} />
    </>
  );
}
