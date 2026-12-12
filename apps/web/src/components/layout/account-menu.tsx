import { useState } from "react";
import { Link } from "react-router";
import {
  ChevronRightIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  OctagonXIcon,
  PlayIcon,
  SunIcon,
  UserRoundIcon,
  WalletIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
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
import { LOCALE_CODE, LOCALE_NAME, LOCALES, useLocale, useT, type Locale } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";
import { SignInWalletsDialog } from "@/features/auth/sign-in-wallets-dialog";
import { SeedFlowDialog } from "@/features/wallets/security/seed-flow-dialog";

const KIND_LABEL = { evm: "account.evm", solana: "account.solana", local: "account.local" } as const;

/** Account, theme, vault lock and sign out in one menu. */
export function AccountMenu() {
  const { data: session } = useSession();
  const vault = useVault();
  const lock = useVaultLock();
  const logout = useLogout();
  const { theme, setTheme } = useTheme();
  const { locale, setLocale } = useLocale();
  const t = useT();
  const stream = useStreamStatus();
  const [walletsOpen, setWalletsOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const settings = useSettings();
  const killSwitch = useKillSwitchDialog();
  if (!session?.authenticated) return null;
  const address = session.address;
  const kind = t(session.kind ? KIND_LABEL[session.kind] : "account.signedIn");
  const canLock = Boolean(vault.data?.unlocked) && !vault.data?.autoUnlock;
  const canLink = session.authMode === "wallet" && (session.kind === "evm" || session.kind === "solana");
  // Quiet, not a banner: one dot and one line until the phrase exists and is written down.
  const phraseTodo = vault.data && (!vault.data.hasSeed ? t("account.createPhrase") : !vault.data.seedBackedUp ? t("account.backUpPhrase") : null);
  const live = settings.data?.tradingMode === "live";
  const segment = (active: boolean) =>
    cn(
      "flex h-6 min-w-8 items-center justify-center rounded-[5px] px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
      active ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
    );
  const streamText = stream === "open" ? t("account.liveOn") : stream === "connecting" ? t("account.liveConnecting") : t("account.liveOff");
  const pill = "inline-flex h-5 items-center gap-1.5 rounded-full border bg-background px-2 text-[11px] font-medium";
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="lg" aria-label={t("account.menuLabel", { name: address ?? kind })} className="relative gap-2 rounded-full px-2.5">
            <span className="relative flex size-7 items-center justify-center rounded-full bg-muted">
              <UserRoundIcon className="size-4" aria-hidden="true" />
              <span
                aria-hidden="true"
                className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background",
                  killSwitch.on ? "bg-danger" : live ? "bg-warning" : "bg-muted-foreground/50",
                )}
              />
            </span>
            <span className="hidden font-mono text-xs lg:inline">{address ? shortMiddle(address, 6, 4) : kind}</span>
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
                <span className="truncate font-mono text-sm">{address ? shortMiddle(address, 8, 6) : "—"}</span>
              </span>
              {address && <CopyButton value={address} label={t("account.copyAddress")} />}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                to="/settings"
                aria-label={live ? t("mode.liveLabel") : t("mode.paperLabel")}
                className={cn(pill, "outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50", live && "border-warning/40 text-warning")}
              >
                <span aria-hidden="true" className={cn("size-1.5 rounded-full", live ? "bg-warning" : "bg-muted-foreground/60")} />
                {live ? t("mode.liveTag") : t("mode.paperTag")}
              </Link>
              <span className={cn(pill, "text-muted-foreground")} role="status" title={streamText}>
                <span
                  aria-hidden="true"
                  className={cn("size-1.5 rounded-full", stream === "open" ? "bg-success" : stream === "connecting" ? "animate-pulse bg-warning" : "bg-danger")}
                />
                {streamText}
              </span>
            </div>
          </div>

          <DropdownMenuGroup className="mt-1.5">
            <DropdownMenuLabel className="px-2 pt-1 pb-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              {t("account.security")}
            </DropdownMenuLabel>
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
            {canLink && (
              <DropdownMenuItem onSelect={() => setWalletsOpen(true)} className="items-start py-1.5">
                <WalletIcon className="mt-0.5" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span>{t("account.signInWallets")}</span>
                  <span className="text-xs text-muted-foreground">{t("account.signInWalletsHint")}</span>
                </span>
                <ChevronRightIcon className="mt-0.5 text-muted-foreground" />
              </DropdownMenuItem>
            )}
            {canLock && (
              <DropdownMenuItem onSelect={() => lock.mutate(undefined, { onSuccess: () => toast.success(t("account.vaultLocked")) })}>
                <LockKeyholeIcon /> {t("account.lockVault")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              disabled={!killSwitch.ready}
              onSelect={killSwitch.openDialog}
              className={killSwitch.on ? undefined : "text-danger focus:bg-danger/10 focus:text-danger"}
            >
              {killSwitch.on ? <PlayIcon /> : <OctagonXIcon className="text-danger" />}
              {killSwitch.on ? t("killSwitch.resume") : t("killSwitch.stopTitle")}
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator className="my-1.5" />
          <div className="flex flex-col gap-1 px-2 py-1">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm">{t("theme.title")}</span>
              <div className="flex rounded-md bg-muted p-0.5" role="radiogroup" aria-label={t("theme.title")}>
                {(
                  [
                    ["light", SunIcon],
                    ["dark", MoonIcon],
                    ["system", MonitorIcon],
                  ] as const
                ).map(([v, Icon]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={theme === v}
                    aria-label={t(`theme.${v}`)}
                    title={t(`theme.${v}`)}
                    onClick={() => setTheme(v as Theme)}
                    className={segment(theme === v)}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm">{t("language.title")}</span>
              <div className="flex rounded-md bg-muted p-0.5" role="radiogroup" aria-label={t("language.title")}>
                {LOCALES.map((l) => (
                  <button
                    key={l}
                    type="button"
                    role="radio"
                    aria-checked={locale === l}
                    aria-label={LOCALE_NAME[l]}
                    title={LOCALE_NAME[l]}
                    lang={l}
                    onClick={() => setLocale(l as Locale)}
                    className={segment(locale === l)}
                  >
                    {LOCALE_CODE[l]}
                  </button>
                ))}
              </div>
            </div>
          </div>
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
      <SignInWalletsDialog open={walletsOpen} onOpenChange={setWalletsOpen} />
      <SeedFlowDialog mode={backupOpen ? "backup" : null} onClose={() => setBackupOpen(false)} />
      {killSwitch.dialog}
    </>
  );
}
