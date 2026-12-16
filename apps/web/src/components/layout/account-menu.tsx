import { useState } from "react";
import { Link, useLocation } from "react-router";
import { CircleHelpIcon, KeyRoundIcon, LockKeyholeIcon, LogOutIcon, OctagonXIcon, PlayIcon, UserRoundCogIcon, UserRoundIcon } from "lucide-react";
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
import { CopyButton } from "@/components/common/copy-button";
import { useLogout, useSession } from "@/hooks/use-session";
import { useSettings } from "@/hooks/use-settings";
import { cn } from "@/lib/utils";
import { useKillSwitchDialog } from "./kill-switch";
import { useStreamStatus } from "@/hooks/use-live-stream";
import { useVault, useVaultLock } from "@/hooks/use-vault";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { SeedFlowDialog } from "@/features/wallets/security/seed-flow-dialog";
import { ACCOUNT_STATE_DOT, ACCOUNT_STATE_LABEL, accountState, KIND_LABEL, STREAM_DOT, STREAM_LABEL } from "./account-status";

/** One short form of the address everywhere in the top bar; the copy button copies the whole one. */
const shortAddress = (address: string) => shortMiddle(address, 6, 4);

/**
 * Who is signed in, the way to the account page, the vault lock and the emergency stop. Appearance, language and
 * sign-in wallets live on the account page (/settings/account); the stop stays here, one click from any page.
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
  const settings = useSettings();
  const killSwitch = useKillSwitchDialog();
  if (!session?.authenticated) return null;
  const address = session.address;
  const kind = t(session.kind ? KIND_LABEL[session.kind] : "account.signedIn");
  const canLock = Boolean(vault.data?.unlocked) && !vault.data?.autoUnlock;
  // Quiet, not a banner: one dot and one line until the phrase exists and is written down.
  const phraseTodo = vault.data && (!vault.data.hasSeed ? t("account.createPhrase") : !vault.data.seedBackedUp ? t("account.backUpPhrase") : null);
  const state = accountState(settings.data);
  const dot = ACCOUNT_STATE_DOT[state];
  const live = state === "live";
  const pill = "inline-flex h-6 items-center gap-1.5 rounded-full border bg-background px-2 text-xs font-medium";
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
            <span className="hidden font-mono text-xs lg:inline">{address ? shortAddress(address) : kind}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72 p-1.5">
          <div className="flex flex-col gap-2 rounded-lg bg-muted/60 p-2.5">
            <div className="flex items-center gap-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-background">
                <UserRoundIcon className="size-4" aria-hidden="true" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-xs text-muted-foreground">{kind}</span>
                <span className="truncate font-mono text-sm" title={address ?? undefined}>
                  {address ? shortAddress(address) : "—"}
                </span>
              </span>
              {address && <CopyButton value={address} label={t("account.copyAddress")} />}
            </div>
            {/* Trading mode and data sync are different things: each pill names its own. */}
            <div className="flex flex-wrap items-center gap-1.5">
              {killSwitch.on && (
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

          <DropdownMenuGroup className="mt-1.5">
            <DropdownMenuItem asChild>
              <Link to="/settings/account">
                <UserRoundCogIcon />
                {t("account.profile")}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/help" state={{ from: location.pathname + location.search + location.hash }}>
                <CircleHelpIcon />
                {t("help.title")}
              </Link>
            </DropdownMenuItem>
            {phraseTodo &&
              (vault.data?.hasSeed ? (
                <DropdownMenuItem onSelect={() => setBackupOpen(true)} className="text-warning focus:text-warning">
                  <KeyRoundIcon className="text-warning" />
                  <span className="flex-1">{phraseTodo}</span>
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem asChild className="text-warning focus:text-warning">
                  <Link to="/wallets/security">
                    <KeyRoundIcon className="text-warning" />
                    <span className="flex-1">{phraseTodo}</span>
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
                  </Link>
                </DropdownMenuItem>
              ))}
            {canLock && (
              <DropdownMenuItem onSelect={() => lock.mutate(undefined, { onSuccess: () => toast.success(t("account.vaultLocked")) })}>
                <LockKeyholeIcon /> {t("account.lockVault")}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>

          {/* The stop sits in its own group, away from the everyday items; it still asks before it acts. */}
          <DropdownMenuSeparator className="my-1.5" />
          <DropdownMenuItem
            disabled={!killSwitch.ready}
            onSelect={killSwitch.openDialog}
            className={killSwitch.on ? undefined : "text-danger focus:bg-danger/10 focus:text-danger"}
          >
            {killSwitch.on ? <PlayIcon /> : <OctagonXIcon className="text-danger" />}
            {killSwitch.on ? t("killSwitch.resume") : t("killSwitch.stopTitle")}
          </DropdownMenuItem>

          {session.authMode === "wallet" && (
            <>
              <DropdownMenuSeparator className="my-1.5" />
              <DropdownMenuItem onSelect={() => logout.mutate()} className="text-muted-foreground">
                <LogOutIcon /> {t("account.signOut")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <SeedFlowDialog mode={backupOpen ? "backup" : null} onClose={() => setBackupOpen(false)} />
      {killSwitch.dialog}
    </>
  );
}
