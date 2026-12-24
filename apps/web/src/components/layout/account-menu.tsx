import { useId, useState, type ComponentProps } from "react";
import { Link, useLocation } from "react-router";
import type { Settings } from "@diversify/shared";
import {
  ChevronDownIcon,
  CircleHelpIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  LogOutIcon,
  OctagonXIcon,
  PlayIcon,
  UserRoundCogIcon,
  UserRoundIcon,
  WalletIcon,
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
import { PreferencesRow } from "./account-menu-preferences";
import { useKillSwitchDialog } from "./kill-switch";

/** One short form of the address everywhere in the top bar; the copy button copies the whole one. */
const shortAddress = (address: string) => shortMiddle(address, 6, 4);

type SessionAction = "lock" | "signOut";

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
            className={cn("gap-2.5 rounded-xl bg-foreground/5 px-2.5 hover:bg-foreground/10 aria-expanded:bg-foreground/10 lg:px-3", MENU_FOCUS)}
          >
            <span className="relative grid size-6 place-items-center">
              <UserRoundIcon className="size-5" aria-hidden="true" />
              {dot && <span aria-hidden="true" className={cn("absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background", dot)} />}
            </span>
            <span className={cn("hidden max-w-36 truncate xl:inline", address && "font-mono")} translate={address ? "no" : undefined}>
              {address ? shortAddress(address) : kind}
            </span>
            <ChevronDownIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className="w-64 max-w-[calc(100vw-1rem)] rounded-xl p-1.5 shadow-lg ring-foreground/8"
        >
          <Identity address={address} kind={kind} mode={settings.data?.tradingMode} stopped={killSwitch.on} stream={stream} />
          <DropdownMenuSeparator className={SEPARATOR} />
          <PreferencesRow />
          <DropdownMenuGroup className="mt-1.5">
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

          <DropdownMenuSeparator className={SEPARATOR} />
          <DropdownMenuGroup className="flex gap-1">
            {canLock && (
              <ActionItem
                icon={LockKeyholeIcon}
                label={t("account.lockShort")}
                name={t("account.lockVault")}
                effect={t("account.lockEffect")}
                onSelect={() => request("lock")}
              />
            )}
            {canSignOut && (
              <ActionItem icon={LogOutIcon} label={t("account.signOut")} effect={t("account.signOutEffect")} onSelect={() => request("signOut")} />
            )}
            {killSwitch.on ? (
              <ActionItem
                icon={PlayIcon}
                label={t("killSwitch.resume")}
                effect={t("killSwitch.bannerTitle")}
                disabled={!killSwitch.ready}
                onSelect={killSwitch.openDialog}
              />
            ) : (
              <ActionItem
                icon={OctagonXIcon}
                label={t("account.stopShort")}
                name={t("killSwitch.stopTitle")}
                effect={t("account.stopEffect")}
                variant="destructive"
                disabled={!killSwitch.ready}
                onSelect={killSwitch.openDialog}
                className="bg-destructive/6 dark:bg-destructive/12"
              />
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={asking === "lock" ? t("account.lockUnsaved") : t("account.signOutUnsaved")}
        description={t("settings.save.leaveDesc")}
        confirmLabel={asking === "lock" ? t("account.lockVault") : t("account.signOut")}
        cancelLabel={t("settings.save.stay")}
        variant="warning"
        onConfirm={() => asking && run(asking)}
      />
      <SeedFlowDialog mode={backupOpen ? "backup" : null} onClose={() => setBackupOpen(false)} />
      {killSwitch.dialog}
    </>
  );
}

const noop = () => {};

/** 36 px like a default button, 44 under a finger; icons and labels line up with the address above them. */
const ROW = "min-h-control-compact gap-2.5 px-2 pointer-coarse:min-h-control-form";
const SEPARATOR = "mx-0 my-1.5";
/** The keyboard's place is a tint, not a frame. Radix moves the focus under the mouse too, and there the hover tint is enough. */
const MENU_FOCUS = "focus-visible:ring-0 focus-visible:not-hover:bg-foreground/12";
const TILE_FOCUS =
  "data-[variant=default]:focus:bg-foreground/5 data-[variant=default]:focus-visible:not-hover:bg-foreground/12 data-[variant=destructive]:focus-visible:not-hover:bg-destructive/20 dark:data-[variant=destructive]:focus-visible:not-hover:bg-destructive/35";

/** Who is signed in, then trading and sync as two separate words (a stop is a third, beside them). */
function Identity({
  address,
  kind,
  mode,
  stopped,
  stream,
}: {
  address: string | null | undefined;
  kind: string;
  mode: Settings["tradingMode"] | undefined;
  stopped: boolean;
  stream: ReturnType<typeof useStreamStatus>;
}) {
  const t = useT();
  const live = mode === "live";
  const Icon = address ? WalletIcon : UserRoundIcon;
  const status = "inline-flex items-center gap-1.5 text-xs text-muted-foreground";
  return (
    <div className="pl-2">
      <div className="flex min-h-control-dense items-center gap-2.5">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        <span
          className={cn("min-w-0 flex-1 truncate text-sm font-medium", address && "font-mono")}
          title={address ? `${kind}: ${address}` : undefined}
          translate={address ? "no" : undefined}
        >
          {address ? shortAddress(address) : kind}
        </span>
        {address && (
          <DropdownMenuItem asChild onSelect={(event) => event.preventDefault()}>
            <CopyButton
              value={address}
              label={t("account.copyAddress")}
              className={cn("size-control-dense rounded-md pointer-coarse:size-control-regular [&_svg:not([class*='size-'])]:size-4", MENU_FOCUS)}
            />
          </DropdownMenuItem>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1 pl-[calc(1rem+0.625rem)]">
        <DropdownMenuItem
          asChild
          className={cn(
            status,
            "-mx-1 -my-0.5 rounded-sm px-1 py-0.5 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-3",
            MENU_FOCUS,
          )}
        >
          <Link to="/settings/trading#trading-mode" aria-label={!mode ? t("account.modeUnknownLabel") : live ? t("mode.liveLabel") : t("mode.paperLabel")}>
            {mode && <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", ACCOUNT_STATE_DOT[mode])} />}
            {!mode ? t("account.modeUnknown") : live ? t("mode.liveTag") : t("mode.paperTag")}
          </Link>
        </DropdownMenuItem>
        <span className={status} role="status" aria-label={t("account.syncLabel", { status: t(STREAM_LABEL[stream]) })}>
          <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", STREAM_DOT[stream])} />
          {t(STREAM_LABEL[stream])}
        </span>
        {stopped && (
          <span className={cn(status, "text-danger")}>
            <OctagonXIcon className="size-3.5 shrink-0" aria-hidden="true" />
            {t("account.stoppedTag")}
          </span>
        )}
      </div>
    </div>
  );
}

function ActionItem({
  icon: Icon,
  label,
  name,
  effect,
  className,
  ...props
}: Omit<ComponentProps<typeof DropdownMenuItem>, "title" | "children"> & {
  icon: LucideIcon;
  label: string;
  name?: string;
  effect: string;
}) {
  const description = useId();
  return (
    <DropdownMenuItem
      aria-label={name ?? label}
      aria-describedby={description}
      className={cn("min-h-control-prominent min-w-0 flex-auto flex-col justify-center gap-1 px-1 py-1 text-center text-xs font-medium", TILE_FOCUS, className)}
      {...props}
    >
      <Icon aria-hidden="true" />
      {label}
      <span id={description} className="sr-only">
        {effect}
      </span>
    </DropdownMenuItem>
  );
}
