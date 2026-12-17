import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import {
  CircleHelpIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  LogOutIcon,
  OctagonXIcon,
  PlayIcon,
  UserRoundCogIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { CopyButton } from "@/components/common/copy-button";
import { hasUnsavedChanges } from "@/features/settings/leave-guard";
import { SeedFlowDialog } from "@/features/wallets/security/seed-flow-dialog";
import { useStreamStatus } from "@/hooks/use-live-stream";
import { useLogout, useSession } from "@/hooks/use-session";
import { useSettings } from "@/hooks/use-settings";
import { useVault, useVaultLock } from "@/hooks/use-vault";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ACCOUNT_STATE_DOT, ACCOUNT_STATE_LABEL, accountState, KIND_LABEL, STREAM_DOT, STREAM_LABEL } from "./account-status";
import { LanguageRow, ThemeRow } from "./account-menu-preferences";
import { useKillSwitchDialog } from "./kill-switch";

/** One short form of the address everywhere in the top bar; the copy button copies the whole one. */
const shortAddress = (address: string) => shortMiddle(address, 6, 4);

type SessionAction = "lock" | "signOut";

/**
 * The account menu, top to bottom: who is signed in and the state of trading and sync; theme and language, each one tap
 * away; the account page and help; then the three actions people mix up, each with its one-line effect so they read as
 * different things: Lock vault (keys sealed on the server, live buys wait), Sign out (this browser only), and, set apart
 * as the one danger action, Emergency stop (no buying at all until resumed). Lock and sign out act at once and only ask
 * when a form on the page has unsaved changes; the stop always asks.
 */
export function AccountMenu() {
  const { data: session } = useSession();
  const vault = useVault();
  const lock = useVaultLock();
  const logout = useLogout();
  const t = useT();
  const location = useLocation();
  const stream = useStreamStatus();
  const [backupOpen, setBackupOpen] = useState(false);
  const [asking, setAsking] = useState<SessionAction | null>(null);
  const settings = useSettings();
  const killSwitch = useKillSwitchDialog();
  if (!session?.authenticated) return null;
  const address = session.address;
  const kind = t(session.kind ? KIND_LABEL[session.kind] : "account.signedIn");
  const canLock = Boolean(vault.data?.unlocked) && !vault.data?.autoUnlock;
  const canSignOut = session.authMode === "wallet";
  // Quiet, not a banner: one line until the phrase exists and is written down.
  const phraseTodo = vault.data && (!vault.data.hasSeed ? t("account.createPhrase") : !vault.data.seedBackedUp ? t("account.backUpPhrase") : null);
  const state = accountState(settings.data);
  const dot = ACCOUNT_STATE_DOT[state];

  // The menu (and with it this component) is gone once the session or the vault changes, so the toast hangs on the
  // promise, not on a mutate callback that would never run.
  function run(action: SessionAction) {
    setAsking(null);
    if (action === "lock") void lock.mutateAsync().then(() => toast.success(t("account.vaultLocked")), noop);
    else void logout.mutateAsync().then(() => toast.success(t("account.signedOut")), noop);
  }
  const request = (action: SessionAction) => (hasUnsavedChanges() ? setAsking(action) : run(action));

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="lg"
            aria-label={t("account.menuLabel", { name: address ?? kind, status: t(ACCOUNT_STATE_LABEL[state]) })}
            className="relative gap-2 rounded-full px-2.5"
          >
            <span className="relative flex size-7 items-center justify-center rounded-full bg-muted">
              <UserRoundIcon className="size-4" aria-hidden="true" />
              {dot && <span aria-hidden="true" className={cn("absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background", dot)} />}
            </span>
            <span className="hidden max-w-[9rem] truncate font-mono text-xs lg:inline">{address ? shortAddress(address) : kind}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" collisionPadding={8} className="w-80 max-w-[calc(100vw-1rem)] p-1.5">
          <Identity address={address} kind={kind} state={state} stopped={killSwitch.on} stream={stream} />

          <DropdownMenuSeparator className="my-1.5" />
          <ThemeRow />
          <LanguageRow />

          <DropdownMenuSeparator className="my-1.5" />
          <DropdownMenuGroup>
            <DropdownMenuItem asChild className={ROW}>
              <Link to="/settings/account">
                <UserRoundCogIcon />
                {t("account.profile")}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild className={ROW}>
              <Link to="/help" state={{ from: location.pathname + location.search + location.hash }}>
                <CircleHelpIcon />
                {t("help.title")}
              </Link>
            </DropdownMenuItem>
            {phraseTodo &&
              (vault.data?.hasSeed ? (
                <DropdownMenuItem onSelect={() => setBackupOpen(true)} className={cn(ROW, "text-warning focus:text-warning")}>
                  <KeyRoundIcon className="text-warning" />
                  {phraseTodo}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem asChild className={cn(ROW, "text-warning focus:text-warning")}>
                  <Link to="/wallets/security">
                    <KeyRoundIcon className="text-warning" />
                    {phraseTodo}
                  </Link>
                </DropdownMenuItem>
              ))}
          </DropdownMenuGroup>

          {(canLock || canSignOut) && (
            <>
              <DropdownMenuSeparator className="my-1.5" />
              <DropdownMenuGroup>
                {canLock && (
                  <ActionItem icon={LockKeyholeIcon} title={t("account.lockVault")} effect={t("account.lockEffect")} onSelect={() => request("lock")} />
                )}
                {canSignOut && (
                  <ActionItem icon={LogOutIcon} title={t("account.signOut")} effect={t("account.signOutEffect")} onSelect={() => request("signOut")} />
                )}
              </DropdownMenuGroup>
            </>
          )}

          {/* The one danger action, set apart at the end and framed so it never reads as another session item. It still asks. */}
          <DropdownMenuSeparator className="my-1.5" />
          {killSwitch.on ? (
            <ActionItem
              icon={PlayIcon}
              title={t("killSwitch.resume")}
              effect={t("killSwitch.bannerTitle")}
              disabled={!killSwitch.ready}
              onSelect={killSwitch.openDialog}
            />
          ) : (
            <ActionItem
              icon={OctagonXIcon}
              title={t("killSwitch.stopTitle")}
              effect={t("account.stopEffect")}
              variant="destructive"
              disabled={!killSwitch.ready}
              onSelect={killSwitch.openDialog}
              className="border border-danger/30"
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={asking === "lock" ? t("account.lockUnsaved") : t("account.signOutUnsaved")}
        description={t("settings.save.leaveDesc")}
        confirmLabel={asking === "lock" ? t("account.lockVault") : t("account.signOut")}
        cancelLabel={t("settings.save.stay")}
        destructive
        onConfirm={() => asking && run(asking)}
      />
      <SeedFlowDialog mode={backupOpen ? "backup" : null} onClose={() => setBackupOpen(false)} />
      {killSwitch.dialog}
    </>
  );
}

const noop = () => {};

/** Menu rows at the regular control height (40), icons at 18 px. */
const ROW = "min-h-10 gap-3 px-2.5 [&_svg:not([class*='size-'])]:size-[18px]";

/** Who is signed in, then trading and sync as two separate words (a stop is a third, beside them). */
function Identity({
  address,
  kind,
  state,
  stopped,
  stream,
}: {
  address: string | null | undefined;
  kind: string;
  state: ReturnType<typeof accountState>;
  stopped: boolean;
  stream: ReturnType<typeof useStreamStatus>;
}) {
  const t = useT();
  const live = state === "live";
  const pill = "inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-xs font-medium";
  return (
    <div className="flex flex-col gap-2.5 px-2.5 pt-2 pb-1">
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full border text-muted-foreground">
          <UserRoundIcon className="size-5" aria-hidden="true" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-xs text-muted-foreground">{kind}</span>
          <span className="truncate font-mono text-sm" title={address ?? undefined} translate="no">
            {address ? shortAddress(address) : "—"}
          </span>
        </span>
        {address && <CopyButton value={address} label={t("account.copyAddress")} />}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {stopped && (
          <span className={cn(pill, "border-danger/40 text-danger")}>
            <OctagonXIcon className="size-3" aria-hidden="true" />
            {t("account.stoppedTag")}
          </span>
        )}
        <Link
          to="/settings"
          aria-label={state === "unknown" ? t("account.modeUnknownLabel") : live ? t("mode.liveLabel") : t("mode.paperLabel")}
          className={cn(pill, "outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50", live && "border-warning/40 text-warning")}
        >
          {state !== "unknown" && <span aria-hidden="true" className={cn("size-1.5 rounded-full", live ? "bg-warning" : "bg-muted-foreground/60")} />}
          {state === "unknown" ? t("account.modeUnknown") : live ? t("mode.liveTag") : t("mode.paperTag")}
        </Link>
        <span className={cn(pill, "text-muted-foreground")} role="status" aria-label={t("account.syncLabel", { status: t(STREAM_LABEL[stream]) })}>
          <span aria-hidden="true" className={cn("size-1.5 rounded-full", STREAM_DOT[stream])} />
          {t(STREAM_LABEL[stream])}
        </span>
      </div>
    </div>
  );
}

/** A menu action named by its title, with what it does on one muted line under it (read as the item's description). */
function ActionItem({
  icon: Icon,
  title,
  effect,
  className,
  ...props
}: Omit<ComponentProps<typeof DropdownMenuItem>, "title" | "children"> & { icon: LucideIcon; title: ReactNode; effect: ReactNode }) {
  const name = useId();
  const line = useId();
  return (
    <DropdownMenuItem aria-labelledby={name} aria-describedby={line} className={cn(ROW, "min-h-12 items-start py-2", className)} {...props}>
      <Icon className="mt-0.5" />
      <span className="flex min-w-0 flex-col">
        <span id={name} className="font-medium">
          {title}
        </span>
        <span id={line} className="text-xs text-muted-foreground group-data-[variant=destructive]/dropdown-menu-item:text-danger/80">
          {effect}
        </span>
      </span>
    </DropdownMenuItem>
  );
}
