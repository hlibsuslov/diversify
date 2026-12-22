import { useRef } from "react";
import { ArchiveIcon, EllipsisVerticalIcon, EyeIcon, PencilIcon, PlayIcon, QrCodeIcon, Trash2Icon, WalletIcon, type LucideIcon } from "lucide-react";
import type { Strategy } from "@diversify/shared";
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
import { Switch } from "@/components/ui/switch";
import { formatUsd, timeUntil } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import type { SheetTab } from "./strategy-dialog";
import { IconTile } from "./strategy-ui";

export interface CardActions {
  onOpen: (s: Strategy, tab?: SheetTab) => void;
  onToggle: (s: Strategy, enabled: boolean) => void;
  onRunNow: (s: Strategy) => void;
  onFund: (s: Strategy) => void;
  onDelete: (s: Strategy) => void;
}

/** When the next buy happens, in a few words; null for a strategy that has nothing scheduled. */
export function nextBuyText(s: Strategy, t: Translate): string | null {
  if (s.state.nextRunAt) return t("strategies.card.next", { when: timeUntil(s.state.nextRunAt) });
  if (s.schedule.mode === "per_deposit") return t("strategies.card.onDeposit");
  if (s.schedule.mode === "threshold") return t(s.lanes.length > 0 ? "strategies.card.whenChainFull" : "strategies.card.whenFull");
  return null;
}

interface ItemProps {
  icon: LucideIcon;
  label: string;
  /** One line on what the action does, or why it is unavailable. */
  hint: string;
  disabled?: boolean;
  destructive?: boolean;
  onSelect: () => void;
}

function MenuItem({ icon, label, hint, disabled, destructive, onSelect }: ItemProps) {
  return (
    <DropdownMenuItem
      disabled={disabled}
      variant={destructive ? "destructive" : "default"}
      onSelect={onSelect}
      className="items-start gap-3 rounded-lg px-2 py-2"
    >
      <IconTile icon={icon} tone={destructive ? "danger" : "muted"} className="size-8" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm leading-snug font-medium">{label}</span>
        <span className="text-xs leading-snug text-pretty text-muted-foreground">{hint}</span>
      </span>
    </DropdownMenuItem>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <DropdownMenuGroup aria-label={title}>
      <DropdownMenuLabel aria-hidden="true" className="px-2 pt-1.5 pb-1">
        {title}
      </DropdownMenuLabel>
      {children}
    </DropdownMenuGroup>
  );
}

/**
 * The on/off switch and the actions menu. Both sit above a card's stretched "open" link (relative z-10),
 * so they stay separate controls inside a card that is clickable as a whole.
 * The menu is grouped (act, configure, danger) and every item says in one line what it does.
 */
export function CardControls({ strategy: s, onOpen, onToggle, onRunNow, onFund, onDelete }: { strategy: Strategy } & CardActions) {
  const t = useT();
  const pot = s.state.potUsd ?? 0;
  // Closed, waiting for buys already sent to settle: nothing can be started or changed any more.
  const closing = s.lifecycle === "closing" || s.lifecycle === "settlement_pending";
  const trigger = useRef<HTMLButtonElement>(null);
  const chosen = useRef<(() => void) | null>(null);
  /**
   * An action that opens a dialog waits until the menu has closed and focus is back on the ⋮ button, so that
   * closing the dialog returns the keyboard user to the card they came from.
   */
  const choose = (action: () => void) => () => {
    chosen.current = action;
  };
  const afterClose = (event: Event) => {
    const action = chosen.current;
    if (!action) return;
    chosen.current = null;
    event.preventDefault();
    trigger.current?.focus({ preventScroll: true });
    action();
  };
  return (
    <div className="relative z-10 flex items-center gap-1.5">
      <Switch
        checked={s.enabled}
        disabled={closing}
        onCheckedChange={(v) => onToggle(s, v)}
        aria-label={t(s.enabled ? "home.brief.pause" : "home.brief.start", { name: s.name })}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            size="icon"
            className="relative after:absolute after:-inset-1.5 after:content-['']"
            aria-label={t("strategies.card.more", { name: s.name })}
          >
            <EllipsisVerticalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-2rem)] p-1.5" onCloseAutoFocus={afterClose}>
          <Group title={t("strategies.menu.groupAct")}>
            <MenuItem
              icon={PlayIcon}
              label={t("strategies.card.spendPot")}
              hint={pot === 0 ? t("strategies.menu.spendEmpty") : t("strategies.menu.spendHint", { amount: formatUsd(pot) })}
              disabled={pot === 0 || closing}
              onSelect={choose(() => onRunNow(s))}
            />
            <MenuItem
              icon={WalletIcon}
              label={t("strategies.card.useBalance")}
              hint={s.enabled ? t("strategies.menu.balanceHint") : t("strategies.menu.balancePaused")}
              disabled={!s.enabled || closing}
              onSelect={choose(() => onFund(s))}
            />
            <MenuItem
              icon={EyeIcon}
              label={t("strategies.card.preview")}
              hint={t("strategies.menu.previewHint")}
              onSelect={choose(() => onOpen(s, "preview"))}
            />
          </Group>
          <DropdownMenuSeparator />
          <Group title={t("strategies.menu.groupConfigure")}>
            <MenuItem
              icon={PencilIcon}
              label={t("strategies.menu.edit")}
              hint={t("strategies.menu.editHint")}
              disabled={closing}
              onSelect={choose(() => onOpen(s, "settings"))}
            />
            <MenuItem
              icon={QrCodeIcon}
              label={t("strategies.deposit.title")}
              hint={t("strategies.menu.depositHint")}
              onSelect={choose(() => onOpen(s, "deposit"))}
            />
          </Group>
          <DropdownMenuSeparator />
          {/* A draft (nothing ever moved) is deleted; any other strategy is closed and archived with its history. */}
          <MenuItem
            icon={s.lifecycle === "draft" ? Trash2Icon : ArchiveIcon}
            label={t(s.lifecycle === "draft" ? "strategies.card.delete" : "strategies.card.close")}
            hint={t(s.lifecycle === "draft" ? "strategies.menu.deleteHint" : "strategies.menu.closeHint")}
            destructive
            disabled={closing}
            onSelect={choose(() => onDelete(s))}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Class for the strategy name that opens the dialog: a button whose hit area is the whole card. */
export const OPEN_LINK =
  "rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-ring/60";
