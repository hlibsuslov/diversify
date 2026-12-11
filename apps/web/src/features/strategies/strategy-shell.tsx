import type { ReactNode, Ref } from "react";
import { PlayIcon, RepeatIcon, WalletIcon } from "lucide-react";
import type { Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChainIcon } from "@/components/common/chain-icon";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";
import { StatusPill } from "./strategy-state";
import { IconTile } from "./strategy-ui";

interface ShellProps {
  onOpenChange: (open: boolean) => void;
  tab: string;
  onTabChange: (tab: string) => void;
  header: ReactNode;
  /** Fixed bar under the content, for Save and Cancel. */
  footer?: ReactNode;
  bodyRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}

/**
 * The strategy window: one centered dialog with a fixed header (identity, state, actions, tabs), a scrolling body and an
 * optional fixed footer. Edits to the form never slide in from the side.
 */
export function StrategyShell({ onOpenChange, tab, onTabChange, header, footer, bodyRef, children }: ShellProps) {
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[92dvh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[min(48rem,calc(100%-2rem))]"
        // Keep focus on the dialog itself: auto-focusing the first field would select its text.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          e.currentTarget instanceof HTMLElement && e.currentTarget.focus();
        }}
      >
        <Tabs value={tab} onValueChange={onTabChange} className="contents">
          {header}
          <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto bg-muted/30 px-4 py-5 sm:px-6">
            {children}
          </div>
          {footer}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

const TAB_LIST =
  "group-data-horizontal/tabs:h-10 h-10 w-full justify-start gap-0 overflow-x-auto rounded-none border-b bg-transparent p-0 px-2 [scrollbar-width:none] sm:gap-1 sm:px-4";
const TAB = "h-full flex-none rounded-none px-2 text-[0.8125rem] sm:px-3 sm:text-sm group-data-horizontal/tabs:after:-bottom-px after:bg-primary";
/** Two halves on a phone (a long label wraps instead of pushing the other button to its own row), side by side from sm up. */
const ACTION =
  "h-auto min-h-9 flex-1 px-2 py-1.5 text-[0.8125rem] leading-tight whitespace-normal sm:h-9 sm:flex-none sm:px-2.5 sm:py-0 sm:text-sm sm:whitespace-nowrap";

export type HeaderTab = "overview" | "deposit" | "settings" | "performance";

interface HeaderProps {
  strategy: Strategy;
  walletLabel: string;
  onToggle: (enabled: boolean) => void;
  onSpend: () => void;
  onFund?: () => void;
}

/**
 * Who this is and what it is doing: chain, name, state, the on/off switch and the two actions that act on money
 * right now. It stays the same on every tab, so the tabs never move under the pointer.
 */
export function StrategyHeader({ strategy: s, walletLabel, onToggle, onSpend, onFund }: HeaderProps) {
  const t = useT();
  const empty = (s.state.potUsd ?? 0) === 0;
  return (
    <header className="flex shrink-0 flex-col gap-4 pt-4 sm:pt-5">
      <div className="flex items-start gap-3 px-4 pr-12 sm:px-6 sm:pr-14">
        <ChainIcon chain={s.chain} size={40} className="mt-0.5" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <DialogTitle className="line-clamp-2 text-lg leading-snug font-semibold text-balance sm:text-xl">{s.name}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="min-w-0 truncate">
              {/* A strategy's own address is named after it: do not say the name twice. */}
              {walletLabel === s.name ? chainShortName(s.chain) : `${chainShortName(s.chain)} · ${walletLabel}`}
            </span>
            <StatusPill strategy={s} />
          </DialogDescription>
        </div>
        <Switch
          className="mt-1.5"
          checked={s.enabled}
          onCheckedChange={onToggle}
          aria-label={t(s.enabled ? "home.brief.pause" : "home.brief.start", { name: s.name })}
        />
      </div>
      <div className="flex gap-2 px-4 sm:px-6">
        <Button variant="outline" className={ACTION} disabled={empty} onClick={onSpend} aria-label={t("strategies.card.spendPot")}>
          <PlayIcon data-icon="inline-start" />
          {/* The pot is on this screen, so a phone can do with the short label. */}
          <span className="sm:hidden">{t("strategies.status.spendNow")}</span>
          <span className="hidden sm:inline">{t("strategies.card.spendPot")}</span>
        </Button>
        {onFund && (
          <Button variant="outline" className={ACTION} disabled={!s.enabled} onClick={onFund}>
            <WalletIcon data-icon="inline-start" />
            {t("strategies.card.useBalance")}
          </Button>
        )}
      </div>
      <TabsList variant="line" className={TAB_LIST}>
        <TabsTrigger value="overview" className={TAB}>
          {t("strategies.dialog.tabOverview")}
        </TabsTrigger>
        <TabsTrigger value="deposit" className={TAB}>
          {t("strategies.dialog.tabDeposit")}
        </TabsTrigger>
        <TabsTrigger value="settings" className={TAB}>
          {t("strategies.dialog.tabSettings")}
        </TabsTrigger>
        <TabsTrigger value="performance" className={TAB}>
          {t("strategies.dialog.tabPerformance")}
        </TabsTrigger>
      </TabsList>
    </header>
  );
}

/** Header of the window that creates a strategy: there is nothing to show yet, only the form. */
export function NewStrategyHeader() {
  const t = useT();
  return (
    <header className="flex shrink-0 items-start gap-3 border-b px-4 py-4 pr-12 sm:px-6 sm:py-5 sm:pr-14">
      <IconTile icon={RepeatIcon} className="size-10" />
      <div className="flex min-w-0 flex-col gap-1">
        <DialogTitle className="text-lg leading-snug font-semibold sm:text-xl">{t("strategies.dialog.newTitle")}</DialogTitle>
        <DialogDescription>{t("strategies.dialog.newSubtitle")}</DialogDescription>
      </div>
    </header>
  );
}

/** The fixed bar under the settings: what state the form is in on the left, Cancel and Save on the right. */
export function SettingsFooter({ status, children }: { status: ReactNode; children: ReactNode }) {
  return (
    <footer className="flex shrink-0 items-center gap-3 border-t bg-popover px-4 py-3 sm:px-6">
      <div className="min-w-0 flex-1 text-sm" aria-live="polite">
        {status}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </footer>
  );
}
