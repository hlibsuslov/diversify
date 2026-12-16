import { useRef, useState, type ReactElement } from "react";
import { ImageUpIcon, Trash2Icon } from "lucide-react";
import { DESTINATION_GLYPHS, DESTINATION_TONES, type ChainKey, type DestinationGlyph, type DestinationIcon, type DestinationTone } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { useMediaQuery } from "@/hooks/use-media-query";
import { encodeUpload, GLYPH_ICON, TONE_CLASS, UPLOAD_TYPES } from "@/lib/destination-icon";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Room for a panel that drops from its trigger; below it (phones, high zoom) the picker is a dialog. */
const ROOMY = "(min-width: 640px) and (min-height: 560px)";

interface EditorProps {
  /** The destination's name, for the preview and the monogram. */
  label: string;
  chain?: ChainKey;
  icon: DestinationIcon | null | undefined;
  /** Keeps the choice; a rejected promise keeps the picker open with its message. */
  onSave: (icon: DestinationIcon | null) => Promise<void> | void;
  saveLabel: string;
  /** The button that opens the picker. */
  children: ReactElement;
}

/** The icon picker behind its trigger: a panel next to it where there is room, a dialog on phones. */
export function DestinationIconEditor({ label, chain, icon, onSave, saveLabel, children }: EditorProps) {
  const t = useT();
  const roomy = useMediaQuery(ROOMY);
  const [open, setOpen] = useState(false);
  const picker = open && (
    <DestinationIconPicker
      label={label}
      chain={chain}
      initial={icon ?? null}
      saveLabel={saveLabel}
      onCancel={() => setOpen(false)}
      onSave={onSave}
      onDone={() => setOpen(false)}
    />
  );
  if (!roomy)
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>{children}</DialogTrigger>
        <DialogContent className="max-h-[92dvh] overflow-y-auto p-4" aria-describedby={undefined}>
          <DialogTitle className="text-base font-medium">{t("wallets.destIcon.label")}</DialogTitle>
          {picker}
        </DialogContent>
      </Dialog>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-0 p-3" aria-label={t("wallets.destIcon.label")}>
        {picker}
      </PopoverContent>
    </Popover>
  );
}

interface PickerProps {
  label: string;
  chain?: ChainKey;
  initial: DestinationIcon | null;
  saveLabel: string;
  onSave: (icon: DestinationIcon | null) => Promise<void> | void;
  onDone: () => void;
  onCancel: () => void;
}

const same = (a: DestinationIcon | null, b: DestinationIcon | null) => JSON.stringify(a) === JSON.stringify(b);

/** A glyph and a tone, or an uploaded picture, with a live preview. Nothing is kept until Save. */
export function DestinationIconPicker({ label, chain, initial, saveLabel, onSave, onDone, onCancel }: PickerProps) {
  const t = useT();
  const file = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<DestinationIcon | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [reading, setReading] = useState(false);
  // The last glyph and tone stay remembered while a picture is previewed, so going back to a glyph keeps them.
  const [glyph, setGlyph] = useState<DestinationGlyph>(initial?.kind === "glyph" ? initial.glyph : "wallet");
  const [tone, setTone] = useState<DestinationTone>(initial?.kind === "glyph" ? initial.tone : "blue");
  const pick = (g: DestinationGlyph, tn: DestinationTone) => {
    setGlyph(g);
    setTone(tn);
    setError(null);
    setDraft({ kind: "glyph", glyph: g, tone: tn });
  };

  async function upload(f: File | undefined) {
    if (!f) return;
    setReading(true);
    setError(null);
    const result = await encodeUpload(f);
    setReading(false);
    if ("problem" in result) return setError(t(`wallets.destIcon.error.${result.problem}`));
    setDraft({ kind: "image", data: result.data });
  }

  async function save() {
    setPending(true);
    setError(null);
    try {
      await onSave(draft);
      onDone();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t("wallets.destIcon.error.failed"));
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex min-w-0 items-center gap-3">
        <DestinationAvatar label={label} icon={draft} chain={chain} size="xl" decorative={!label} />
        <span className="truncate font-medium">{label}</span>
      </div>
      <ToggleGroup
        type="single"
        role="radiogroup"
        aria-label={t("wallets.destIcon.glyphs")}
        value={draft?.kind === "glyph" ? draft.glyph : ""}
        onValueChange={(v) => v && pick(v as DestinationGlyph, tone)}
        spacing={1}
        className="grid w-full grid-cols-8 gap-1"
        disabled={pending}
      >
        {DESTINATION_GLYPHS.map((g) => {
          const Glyph = GLYPH_ICON[g];
          return (
            <ToggleGroupItem
              key={g}
              value={g}
              aria-label={t(`wallets.destIcon.glyph.${g}`)}
              title={t(`wallets.destIcon.glyph.${g}`)}
              className="aspect-square h-auto w-full min-w-0 p-0 text-muted-foreground data-[state=on]:bg-muted data-[state=on]:text-foreground data-[state=on]:ring-2 data-[state=on]:ring-foreground/60"
            >
              <Glyph className="size-[1.125rem]" />
            </ToggleGroupItem>
          );
        })}
      </ToggleGroup>
      <ToggleGroup
        type="single"
        role="radiogroup"
        aria-label={t("wallets.destIcon.tones")}
        value={draft?.kind === "glyph" ? draft.tone : ""}
        onValueChange={(v) => v && pick(glyph, v as DestinationTone)}
        spacing={1}
        className="grid w-full grid-cols-8 gap-1"
        disabled={pending}
      >
        {DESTINATION_TONES.map((tn) => (
          <ToggleGroupItem
            key={tn}
            value={tn}
            aria-label={t(`wallets.destIcon.tone.${tn}`)}
            title={t(`wallets.destIcon.tone.${tn}`)}
            className="aspect-square h-auto w-full min-w-0 rounded-full p-0 data-[state=on]:bg-transparent data-[state=on]:ring-2 data-[state=on]:ring-foreground/60"
          >
            <span className={cn("flex size-6 items-center justify-center rounded-full ring-1 ring-foreground/10 ring-inset", TONE_CLASS[tn])}>
              <span className="size-2 rounded-full bg-current" />
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={file}
          type="file"
          accept={UPLOAD_TYPES.join(",")}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="destination-icon-file"
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Button type="button" variant="outline" size="sm" loading={reading} disabled={pending} onClick={() => file.current?.click()}>
          <ImageUpIcon data-icon="inline-start" />
          {t("wallets.destIcon.upload")}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={pending || draft === null} onClick={() => setDraft(null)}>
          <Trash2Icon data-icon="inline-start" />
          {t("wallets.destIcon.remove")}
        </Button>
      </div>
      {error && <FieldError role="alert">{error}</FieldError>}
      <div className="flex justify-end gap-2 border-t pt-3">
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button type="button" loading={pending} disabled={same(draft, initial) || reading} onClick={() => void save()}>
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}
