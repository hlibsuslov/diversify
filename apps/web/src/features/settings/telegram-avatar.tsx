import { useState } from "react";
import { toast } from "sonner";
import { TELEGRAM_AVATARS, type TelegramAvatar, type TelegramStatus } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useSetTelegramAvatar } from "@/hooks/use-telegram";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const picture = (id: TelegramAvatar) => `/telegram-avatars/${id}.webp`;

/** The bot's profile photo: the row shows the chosen one, the six pictures are in a dialog. */
export function AvatarRow({ status }: { status: TelegramStatus }) {
  const t = useT();
  const set = useSetTelegramAvatar();
  const [open, setOpen] = useState(false);
  const chosen = set.isPending ? set.variables : status.avatar;

  function choose(id: TelegramAvatar) {
    set.mutate(id, {
      onSuccess: () => {
        setOpen(false);
        toast.success(t("settings.telegram.avatarSet"));
      },
      onError: (err) => toast.error(err.message),
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {status.avatar && <img src={picture(status.avatar)} alt="" width={32} height={32} className="size-8 rounded-full" />}
      <span className="min-w-0 truncate">{status.avatar ? t(`settings.telegram.avatars.${status.avatar}`) : t("settings.telegram.avatarOwn")}</span>
      <DialogTrigger asChild>
        <Button variant="ghost" size="lg" className="ml-auto text-link hover:text-link" aria-label={t("settings.telegram.changeAvatar")}>
          {t("settings.telegram.change")}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t("settings.telegram.avatarRow")}</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-3 gap-3">
          {TELEGRAM_AVATARS.map((id) => (
            <button
              key={id}
              type="button"
              disabled={set.isPending}
              aria-pressed={chosen === id}
              onClick={() => choose(id)}
              className={cn(
                "flex flex-col items-center gap-1.5 rounded-xl p-2 text-xs text-muted-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60",
                chosen === id && "bg-muted font-medium text-foreground",
              )}
            >
              <span className="relative">
                <img src={picture(id)} alt="" width={80} height={80} className="size-20 rounded-full" />
                {set.isPending && set.variables === id && <Spinner className="absolute inset-0 m-auto size-5 text-white" />}
              </span>
              {t(`settings.telegram.avatars.${id}`)}
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
