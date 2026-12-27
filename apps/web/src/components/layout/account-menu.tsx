import { useId, useState, type ComponentProps, type KeyboardEvent } from "react";
import { Link, useLocation } from "react-router";
import { DropdownMenu as Menu } from "radix-ui";
import { ChevronDownIcon, KeyRoundIcon, OctagonXIcon, PlayIcon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useEngineNews } from "@/features/live/engine-news";
import { hasUnsavedChanges } from "@/features/settings/leave-guard";
import { SeedFlowDialog } from "@/features/wallets/security/seed-flow-dialog";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useLogout, useSession } from "@/hooks/use-session";
import { useSettings } from "@/hooks/use-settings";
import { useVault, useVaultLock } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ACCOUNT_STATE_LABEL, ACCOUNT_STATE_WORD, accountState } from "./account-status";
import { FRAME } from "./frame";
import { useKillSwitchDialog } from "./kill-switch";

type SessionAction = "lock" | "signOut";

/**
 * The account menu: the bar grows by one line of words. The word that opens it says how the engine trades, so nothing has to be
 * opened to see that; in it, how things stand is on the left, what to do on the right, the emergency stop last, under the pointer.
 * Theme and language are in Settings, Account.
 */
export function AccountMenu() {
  const { data: session } = useSession();
  const t = useT();
  const { data: settings } = useSettings();
  const lost = useLost();
  const inRow = useMediaQuery("(min-width: 1280px)");
  const [backupOpen, setBackupOpen] = useState(false);
  const killSwitch = useKillSwitchDialog();
  const { request, dialog } = useSessionActions();
  if (!session?.authenticated) return null;
  const state = accountState(settings, lost);

  return (
    <>
      <Menu.Root>
        <Menu.Trigger
          aria-label={t("account.menuLabel", { status: t(ACCOUNT_STATE_LABEL[state]) })}
          className={cn(
            "group -mr-2 flex h-16 min-w-11 cursor-pointer items-center gap-1 px-2 text-[15px] font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:bg-foreground/10 aria-expanded:text-foreground",
            state === "stopped" && "text-danger hover:text-danger aria-expanded:text-danger",
          )}
        >
          {t(ACCOUNT_STATE_WORD[state])}
          <ChevronDownIcon
            className="size-4 shrink-0 transition-transform md:max-lg:hidden group-aria-expanded:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            align="end"
            // Under the bar's own line.
            sideOffset={1}
            aria-orientation={inRow ? "horizontal" : "vertical"}
            onKeyDown={alongTheRow}
            // The page's scrollbar is gone while a menu is open: its room is kept, so the words stay under the bar's.
            className="z-50 max-h-(--radix-dropdown-menu-content-available-height) w-(--radix-dropdown-menu-content-available-width) overflow-y-auto border-b bg-background shadow-[0_16px_24px_-20px_rgb(0_0_0/0.25)] pr-(--removed-body-scroll-bar-size,0px) duration-150 outline-none data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
          >
            <div className={cn(FRAME, "flex flex-col py-2 xl:h-14 xl:flex-row xl:items-center xl:gap-x-7 xl:py-0")}>
              <Standing onBackup={() => setBackupOpen(true)} />
              <Places />
              <Actions request={request} killSwitch={killSwitch} />
            </div>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      {dialog}
      <SeedFlowDialog mode={backupOpen ? "backup" : null} onClose={() => setBackupOpen(false)} />
      {killSwitch.dialog}
    </>
  );
}

const noop = () => {};

/** The server doesn't answer: the stream is gone, or how things stand could not be read. */
function useLost(): boolean {
  const { lost } = useEngineNews();
  const { isError, data, errorUpdateCount } = useSettings();
  return lost || isError || (!data && errorUpdateCount > 0);
}

/** In a row the arrows to the sides lead along it, too. */
function alongTheRow(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not([data-disabled])')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === "ArrowRight" ? at + 1 : Math.max(at, 0) - 1;
  items.at(next % items.length)?.focus();
}

/** Locking and signing out, after a question when a settings page has changes that aren't saved. */
function useSessionActions() {
  const t = useT();
  const lock = useVaultLock();
  const logout = useLogout();
  const [asking, setAsking] = useState<SessionAction | null>(null);

  // The menu (and with it this component) is gone once the session or the vault changes, so the toast hangs on the
  // promise, not on a mutate callback that would never run.
  function run(action: SessionAction) {
    setAsking(null);
    if (action === "lock") void lock.mutateAsync().then(() => toast.success(t("account.vaultLocked")), noop);
    else void logout.mutateAsync().then(() => toast.success(t("account.signedOut")), noop);
  }
  const request = (action: SessionAction) => (hasUnsavedChanges() ? setAsking(action) : run(action));
  const dialog = (
    <ConfirmDialog
      open={asking !== null}
      onOpenChange={(open) => !open && setAsking(null)}
      figure={asking === "lock" ? "sleep" : "shrug"}
      title={asking === "lock" ? t("account.lockUnsaved") : t("account.signOutUnsaved")}
      description={t("settings.save.leaveDesc")}
      confirmLabel={asking === "lock" ? t("account.lockVault") : t("account.signOut")}
      cancelLabel={t("settings.save.stay")}
      variant="warning"
      onConfirm={() => asking && run(asking)}
    />
  );
  return { request, dialog };
}

/**
 * One word of the menu: it darkens under the pointer like the bar's tabs, and is underlined where the keyboard is. One with an `effect`, which
 * is said after it, needs an `aria-label`.
 */
function Word({ effect, className, children, ...props }: ComponentProps<typeof Menu.Item> & { effect?: string }) {
  const description = useId();
  return (
    <Menu.Item
      aria-describedby={effect && description}
      title={effect}
      className={cn(
        "flex min-h-11 cursor-pointer items-center gap-2 text-[15px] font-medium whitespace-nowrap text-muted-foreground underline-offset-6 outline-none transition-colors select-none hover:text-foreground focus:text-foreground focus-visible:not-hover:underline data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
        className,
      )}
      {...props}
    >
      {effect ? (
        <>
          {children}
          <span id={description} className="sr-only">
            {effect}
          </span>
        </>
      ) : (
        children
      )}
    </Menu.Item>
  );
}

/** How things stand: the trading mode, in words and leading to its setting, a lost connection, and the phrase until it is written down. */
function Standing({ onBackup }: { onBackup: () => void }) {
  const t = useT();
  const mode = useSettings().data?.tradingMode;
  const lost = useLost();
  const vault = useVault().data;
  const todo = "text-warning hover:text-warning focus:text-warning";
  return (
    <div className="contents xl:mr-auto xl:flex xl:items-center xl:gap-x-7">
      <Word asChild className="text-foreground">
        <Link to="/settings/trading#trading-mode" aria-label={t(!mode ? "account.modeUnknownLabel" : mode === "live" ? "mode.liveLabel" : "mode.paperLabel")}>
          {t(!mode ? "account.modeUnknown" : mode === "live" ? "account.state.live" : "account.state.paper")}
        </Link>
      </Word>
      {lost && (
        <span role="status" className="flex min-h-11 items-center text-[15px] text-warning" aria-label={t("account.state.lost")}>
          {t("account.liveOff")}
        </span>
      )}
      {vault && !vault.hasSeed && (
        <Word asChild className={todo}>
          <Link to="/wallets/security">
            <KeyRoundIcon aria-hidden="true" />
            {t("account.createPhrase")}
          </Link>
        </Word>
      )}
      {vault?.hasSeed && !vault.seedBackedUp && (
        <Word className={todo} onSelect={onBackup}>
          <KeyRoundIcon aria-hidden="true" />
          {t("account.backUpPhrase")}
        </Word>
      )}
    </div>
  );
}

function Places() {
  const t = useT();
  const { pathname, search, hash } = useLocation();
  return (
    <>
      <Word asChild>
        <Link to="/settings/account">{t("account.profile")}</Link>
      </Word>
      <Word asChild>
        <Link to="/help" state={{ from: pathname + search + hash }}>
          {t("help.title")}
        </Link>
      </Word>
    </>
  );
}

function Actions({ request, killSwitch }: { request: (action: SessionAction) => void; killSwitch: ReturnType<typeof useKillSwitchDialog> }) {
  const t = useT();
  const { data: session } = useSession();
  const vault = useVault().data;
  return (
    <>
      {session?.authMode === "wallet" && (
        <Word aria-label={t("account.signOut")} effect={t("account.signOutEffect")} onSelect={() => request("signOut")}>
          {t("account.signOut")}
        </Word>
      )}
      {vault?.unlocked && !vault.autoUnlock && (
        <Word aria-label={t("account.lockVault")} effect={t("account.lockEffect")} onSelect={() => request("lock")}>
          {t("account.lockShort")}
        </Word>
      )}
      {killSwitch.on ? (
        <Word
          aria-label={t("killSwitch.resumeConfirm")}
          className="text-foreground"
          effect={t("killSwitch.bannerTitle")}
          disabled={!killSwitch.ready}
          onSelect={killSwitch.openDialog}
        >
          <PlayIcon aria-hidden="true" />
          {t("killSwitch.resumeConfirm")}
        </Word>
      ) : (
        <Word
          aria-label={t("killSwitch.stopTitle")}
          className="text-danger hover:text-danger focus:text-danger"
          effect={t("account.stopEffect")}
          disabled={!killSwitch.ready}
          onSelect={killSwitch.openDialog}
        >
          <OctagonXIcon aria-hidden="true" />
          {t("killSwitch.stopTitle")}
        </Word>
      )}
    </>
  );
}
