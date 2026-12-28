import { useState } from "react";
import { BotIcon, PencilIcon } from "lucide-react";
import { toast } from "sonner";
import { TELEGRAM_AVATARS, type TelegramAvatar, type TelegramAvatarBackground, type TelegramStatus } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useRemoveTelegramAvatar, useSetTelegramAvatar } from "@/hooks/use-telegram";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const picture = (id: TelegramAvatar, background: TelegramAvatarBackground) => `/telegram-avatars/${id}${background === "light" ? "-light" : ""}.webp`;

/** The bot's profile photo, itself the button that opens the choice. */
export function AvatarButton({ status }: { status: TelegramStatus }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        aria-label={t("settings.telegram.changeAvatar")}
        className="relative size-14 shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        {status.avatar ? (
          <img src={picture(status.avatar, status.avatarBackground)} alt="" width={56} height={56} className="size-14 rounded-full border" />
        ) : (
          <span className="flex size-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <BotIcon className="size-6" aria-hidden="true" />
          </span>
        )}
        <span className="absolute -right-0.5 -bottom-0.5 flex size-6 items-center justify-center rounded-full border bg-card text-muted-foreground">
          <PencilIcon className="size-3" aria-hidden="true" />
        </span>
      </DialogTrigger>
      {/* Opens on the chosen picture, not on the first control in it. */}
      <DialogContent
        aria-describedby={undefined}
        onOpenAutoFocus={(e) => {
          const chosen = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[aria-pressed="true"]');
          if (!chosen) return;
          e.preventDefault();
          chosen.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("settings.telegram.avatarRow")}</DialogTitle>
        </DialogHeader>
        <Picker status={status} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted with the dialog, so every opening starts from what the bot wears. Nothing is sent until the button is pressed. */
function Picker({ status, onDone }: { status: TelegramStatus; onDone: () => void }) {
  const t = useT();
  const set = useSetTelegramAvatar();
  const remove = useRemoveTelegramAvatar();
  const [avatar, setAvatar] = useState<TelegramAvatar>(status.avatar ?? "calm");
  const [background, setBackground] = useState(status.avatarBackground);
  const unchanged = avatar === status.avatar && background === status.avatarBackground;

  function apply() {
    set.mutate(
      { avatar, background },
      {
        onSuccess: () => {
          onDone();
          toast.success(t("settings.telegram.avatarSet"));
        },
        onError: (err) => toast.error(err.message),
      },
    );
  }

  function drop() {
    remove.mutate(undefined, {
      onSuccess: () => {
        onDone();
        toast.success(t("settings.telegram.avatarRemoved"));
      },
      onError: (err) => toast.error(err.message),
    });
  }

  return (
    <>
      <div
        className={cn(
          "relative flex flex-col items-center gap-2 rounded-2xl py-5 transition-colors duration-200",
          background === "light" ? "bg-[#e9edf5] text-[#111827]" : "bg-black text-white",
        )}
      >
        <BackgroundToggle background={background} onChange={setBackground} />
        <img src={picture(avatar, background)} alt="" width={144} height={144} className="size-36 rounded-full shadow-lg" />
        <p className="text-sm font-medium" aria-live="polite">
          {t(`settings.telegram.avatars.${avatar}`)}
        </p>
      </div>
      <div className="grid grid-cols-6 gap-1.5">
        {TELEGRAM_AVATARS.map((id) => (
          <button
            key={id}
            type="button"
            aria-label={t(`settings.telegram.avatars.${id}`)}
            aria-pressed={avatar === id}
            onClick={() => setAvatar(id)}
            className={cn(
              "rounded-full p-0.5 ring-2 ring-transparent transition outline-none hover:ring-border focus-visible:ring-ring/60",
              avatar === id && "ring-primary hover:ring-primary",
            )}
          >
            <img src={picture(id, background)} alt="" width={48} height={48} className="aspect-square w-full rounded-full border" />
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <Button size="lg" disabled={unchanged || remove.isPending} loading={set.isPending} onClick={apply}>
          {t("settings.telegram.avatarApply")}
        </Button>
        <Button variant="ghost" className="text-muted-foreground hover:text-destructive" disabled={set.isPending} loading={remove.isPending} onClick={drop}>
          {t("settings.telegram.avatarRemove")}
        </Button>
      </div>
    </>
  );
}

/** A large and a small half circle that turn against each other (after 21st.dev's theme toggle buttons, in CSS). */
function BackgroundToggle({ background, onChange }: { background: TelegramAvatarBackground; onChange: (next: TelegramAvatarBackground) => void }) {
  const t = useT();
  const dark = background === "dark";
  const turn = "origin-center transition-transform duration-300 ease-in-out motion-reduce:transition-none";
  return (
    <button
      type="button"
      aria-label={t(dark ? "settings.telegram.avatarLight" : "settings.telegram.avatarDark")}
      onClick={() => onChange(dark ? "light" : "dark")}
      className="absolute top-2.5 right-2.5 size-9 rounded-full bg-black ring-1 ring-white/25 outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring active:scale-95"
    >
      <svg viewBox="0 0 240 240" fill="none" aria-hidden="true">
        <g className={cn(turn, dark && "-rotate-180")}>
          <path d="M120 67.5C149.25 67.5 172.5 90.75 172.5 120C172.5 149.25 149.25 172.5 120 172.5" fill="white" />
          <path d="M120 67.5C90.75 67.5 67.5 90.75 67.5 120C67.5 149.25 90.75 172.5 120 172.5" fill="black" />
        </g>
        <path
          className={cn(turn, dark && "rotate-180")}
          d="M120 3.75C55.5 3.75 3.75 55.5 3.75 120C3.75 184.5 55.5 236.25 120 236.25C184.5 236.25 236.25 184.5 236.25 120C236.25 55.5 184.5 3.75 120 3.75ZM120 214.5V172.5C90.75 172.5 67.5 149.25 67.5 120C67.5 90.75 90.75 67.5 120 67.5V25.5C172.5 25.5 214.5 67.5 214.5 120C214.5 172.5 172.5 214.5 120 214.5Z"
          fill="white"
        />
      </svg>
    </button>
  );
}
