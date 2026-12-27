import type { ReactNode, Ref } from "react";
import { PlayIcon, WalletIcon } from "lucide-react";
import type { Strategy } from "@diversify/shared";
import type { Mood } from "@diversify/shared/mascot";
import { Button } from "@/components/ui/button";
import { Dialog, DIALOG_FOOTER_ACTIONS, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChainIcon } from "@/components/common/chain-icon";
import { Mascot } from "@/components/common/mascot";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { StrategySettingsSection } from "./strategy-sections";
import { StatusPill } from "./strategy-state";

interface ShellProps {
  onOpenChange: (open: boolean) => void;
  tab: HeaderTab;
  onTabChange: (tab: string) => void;
  header: ReactNode;
  /** Fixed bar under the content, for Save and Cancel. */
  footer?: ReactNode;
  bodyRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}

/**
 * The strategy window: one centered, wide dialog (the whole screen on a phone) with a fixed header (identity, state, actions,
 * tabs), a scrolling body and an optional fixed footer. Edits to the form never slide in from the side.
 */
export function StrategyShell({ onOpenChange, tab, onTabChange, header, footer, bodyRef, children }: ShellProps) {
  const mutedBody = tab === "performance" || tab === "overview";
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        // Wide on a desktop (the Modal "xl" width), the whole screen on a phone, like a sheet.
        className={cn(
          "flex max-h-[92dvh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:h-[min(42rem,92dvh)] sm:max-w-5xl max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:ring-0",
        )}
        // Keep focus on the dialog itself: auto-focusing the first field would select its text.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          e.currentTarget instanceof HTMLElement && e.currentTarget.focus();
        }}
      >
        <Tabs value={tab} onValueChange={onTabChange} className="contents">
          {header}
          <div
            ref={bodyRef}
            className={cn(
              "min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6",
              mutedBody && "bg-muted/30",
              tab === "overview" && "p-3 sm:p-5",
              tab === "settings" && "max-sm:py-2",
            )}
          >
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
const ACTION = "h-auto min-h-9 flex-1 px-1.5 py-1.5 text-[0.8125rem] leading-tight whitespace-normal sm:flex-none sm:whitespace-nowrap";

export type HeaderTab = "overview" | "deposit" | "settings" | "performance";

interface HeaderProps {
  strategy: Strategy;
  walletLabel: string;
  onToggle: (enabled: boolean) => void;
  onSpend: () => void;
  onFund?: () => void;
  /** The settings hold an unsaved draft: the Settings tab is marked. */
  draft?: boolean;
}

/**
 * Who this is and what it is doing: chain, name, state, the on/off switch and the two actions that act on money right now, in one
 * row on a desktop. It stays the same on every tab, so the tabs never move under the pointer.
 */
export function StrategyHeader({ strategy: s, walletLabel, onToggle, onSpend, onFund, draft }: HeaderProps) {
  const t = useT();
  const empty = (s.state.potUsd ?? 0) === 0;
  return (
    <header className="flex shrink-0 flex-col gap-1.5 pt-3 sm:gap-3 sm:pt-4">
      {/* Phone: name and switch on the first line, the two actions as halves under them. Wider: one row. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-4 sm:flex-nowrap sm:px-6 sm:pr-16">
        <ChainIcon chain={s.chain} size={32} />
        <div className="flex min-w-0 flex-1 basis-0 flex-col gap-0.5">
          <DialogTitle className="line-clamp-2 text-base leading-snug font-semibold text-balance sm:text-lg">{s.name}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="min-w-0 truncate">
              {/* A strategy's own address is named after it: do not say the name twice. */}
              {walletLabel === s.name ? chainShortName(s.chain) : `${chainShortName(s.chain)} · ${walletLabel}`}
            </span>
            <StatusPill strategy={s} inline />
          </DialogDescription>
        </div>
        <Switch
          className="order-2 shrink-0 max-sm:mr-10 sm:order-4 sm:ml-2"
          checked={s.enabled}
          onCheckedChange={onToggle}
          aria-label={t(s.enabled ? "home.brief.pause" : "home.brief.start", { name: s.name })}
        />
        <div className="order-3 flex w-full items-stretch gap-2 sm:w-auto">
          <Button variant="secondary" className={ACTION} disabled={empty} onClick={onSpend} aria-label={t("strategies.card.spendPot")}>
            <PlayIcon data-icon="inline-start" />
            {/* The pot is on this screen, so a phone can do with the short label. */}
            <span className="sm:hidden">{t("strategies.status.spendNow")}</span>
            <span className="hidden sm:inline">{t("strategies.card.spendPot")}</span>
          </Button>
          {onFund && (
            <Button variant="secondary" className={ACTION} disabled={!s.enabled} onClick={onFund}>
              <WalletIcon data-icon="inline-start" />
              {t("strategies.card.useBalance")}
            </Button>
          )}
        </div>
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
          {draft && (
            <>
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
              <span className="sr-only">, {t("drafts.tabMark")}</span>
            </>
          )}
        </TabsTrigger>
        <TabsTrigger value="performance" className={TAB}>
          {t("strategies.dialog.tabPerformance")}
        </TabsTrigger>
      </TabsList>
    </header>
  );
}

/** What the mascot does at the steps of a new strategy. At Review, where the money is told, it is at rest. */
const STEP_MOODS: Partial<Record<StrategySettingsSection, Mood>> = {
  general: "sign",
  source: "resume",
  allocation: "look",
  timing: "wait",
  destination: "confirm",
};

/** Header of the window that creates a strategy: there is nothing to show yet, only the form. */
export function NewStrategyHeader({ copy, step }: { copy?: boolean; step: StrategySettingsSection }) {
  const t = useT();
  return (
    <header className="flex shrink-0 items-center gap-3 border-b px-4 py-3 pr-14 sm:px-6 sm:py-4 sm:pr-16">
      <Mascot mood={STEP_MOODS[step] ?? "rest"} live="once" className="-my-3 -ml-2 size-15" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <DialogTitle className="text-base leading-snug font-semibold sm:text-lg">
          {t(copy ? "strategies.dialog.copyTitle" : "strategies.dialog.newTitle")}
        </DialogTitle>
        <DialogDescription>{t(copy ? "strategies.dialog.copySubtitle" : "strategies.dialog.newSubtitle")}</DialogDescription>
      </div>
    </header>
  );
}

/**
 * The fixed bar under the settings: what state the form is in on the left, then a secondary action (Discard) and Close and Save
 * at the end, Save rightmost. On a phone Close and Save are two equal halves under the status line.
 */
export function SettingsFooter({ status, secondary, children }: { status: ReactNode; secondary?: ReactNode; children: ReactNode }) {
  return (
    <footer className={cn("flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t bg-popover px-4 py-3 sm:px-6", DIALOG_FOOTER_ACTIONS)}>
      <div className="min-w-0 flex-1 basis-0 text-sm sm:basis-48" aria-live="polite">
        {status}
      </div>
      {secondary}
      <div className="grid w-full shrink-0 grid-cols-2 gap-2 sm:flex sm:w-auto sm:items-center">{children}</div>
    </footer>
  );
}
