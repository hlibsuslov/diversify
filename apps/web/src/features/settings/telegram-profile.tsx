import { useState, type FormEvent, type ReactNode } from "react";
import { ExternalLinkIcon, PencilIcon } from "lucide-react";
import { toast } from "sonner";
import { TelegramProfile, type TelegramStatus } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useSetTelegramProfile, useTelegramProfile } from "@/hooks/use-telegram";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { handle } from "./notifications-model";
import { AvatarButton } from "./telegram-avatar";

/** The bot as the people who open it see it: picture, name and what it says about itself, each changeable here. */
export function BotProfile({ status }: { status: TelegramStatus }) {
  const t = useT();
  const profile = useTelegramProfile(status.botUsername);
  const username = status.botUsername ? handle(status.botUsername) : t("settings.telegram.theBot");
  return (
    <div className="flex items-start gap-3 py-4 pr-2 pl-4 sm:pr-3 sm:pl-5">
      <AvatarButton status={status} />
      <div className="min-w-0 flex-1">
        {profile.isPending ? <Skeleton className="h-5 w-32" /> : <p className="truncate text-base font-semibold">{profile.data?.name ?? username}</p>}
        {status.botUsername && (
          <a
            href={`https://t.me/${status.botUsername.replace(/^@/, "")}`}
            target="_blank"
            rel="noreferrer noopener"
            title={t("settings.telegram.openChat")}
            className="inline-flex max-w-full items-center gap-1 rounded-sm text-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <span className="wrap-anywhere">{username}</span>
            <ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden="true" />
          </a>
        )}
        {profile.data?.about && <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">{profile.data.about}</p>}
      </div>
      {profile.data && <EditProfile bot={status.botUsername} profile={profile.data} />}
    </div>
  );
}

function EditProfile({ bot, profile }: { bot: string | null; profile: TelegramProfile }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="lg" className="shrink-0 text-link hover:text-link" aria-label={t("settings.telegram.editProfile")}>
          <PencilIcon data-icon="inline-start" aria-hidden="true" />
          <span className="max-sm:sr-only">{t("settings.telegram.edit")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t("settings.telegram.editProfile")}</DialogTitle>
        </DialogHeader>
        <ProfileForm bot={bot} profile={profile} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function ProfileForm({ bot, profile, onDone }: { bot: string | null; profile: TelegramProfile; onDone: () => void }) {
  const t = useT();
  const save = useSetTelegramProfile(bot);
  const [value, setValue] = useState(profile);
  const parsed = TelegramProfile.safeParse(value);
  const unchanged = value.name === profile.name && value.about === profile.about && value.description === profile.description;
  const set = (key: keyof TelegramProfile) => (e: { target: { value: string } }) => setValue({ ...value, [key]: e.target.value });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!parsed.success) return;
    save.mutate(parsed.data, {
      onSuccess: () => {
        onDone();
        toast.success(t("settings.telegram.profileSaved"));
      },
      onError: (err) => toast.error(err.message),
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <ProfileField id="tg-name" label={t("settings.telegram.nameField")} length={value.name.length} max={64}>
        <input id="tg-name" value={value.name} maxLength={64} required onChange={set("name")} className={BARE} />
      </ProfileField>
      <ProfileField id="tg-about" label={t("settings.telegram.aboutField")} length={value.about.length} max={120}>
        <textarea
          id="tg-about"
          value={value.about}
          maxLength={120}
          rows={1}
          placeholder={t("settings.telegram.aboutHint")}
          onChange={set("about")}
          className={cn(BARE, "field-sizing-content resize-none")}
        />
      </ProfileField>
      <ProfileField id="tg-description" label={t("settings.telegram.descriptionField")} length={value.description.length} max={512}>
        <textarea
          id="tg-description"
          value={value.description}
          maxLength={512}
          rows={1}
          placeholder={t("settings.telegram.descriptionHint")}
          onChange={set("description")}
          className={cn(BARE, "max-h-32 field-sizing-content resize-none")}
        />
      </ProfileField>
      <Button type="submit" size="lg" className="mt-1 self-end" disabled={unchanged || !parsed.success} loading={save.isPending}>
        {t("settings.telegram.saveProfile")}
      </Button>
    </form>
  );
}

/** A field without a frame, as Telegram draws its own: a quiet ground, the name and the count above it. */
const BARE =
  "block w-full rounded-xl bg-muted/60 px-3 py-2 text-base outline-none transition-colors placeholder:text-muted-foreground focus:bg-muted md:text-sm";

function ProfileField({ id, label, length, max, children }: { id: string; label: string; length: number; max: number; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 flex justify-between px-3 text-xs text-muted-foreground">
        <label htmlFor={id}>{label}</label>
        <span aria-hidden="true" className="tabular-nums">
          {length}/{max}
        </span>
      </div>
      {children}
    </div>
  );
}
