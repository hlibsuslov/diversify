import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Figure } from "./mascot-play";
import { FigureHeader } from "./secret-header";

/** For the `DialogContent` around a `WindowForm`. */
export const FORM_WINDOW = "max-h-[90dvh] overflow-y-auto sm:max-w-md";

/** The buttons alone, without the band that would set them apart from the form. */
export const QUIET_FOOTER = "mx-0 mb-0 rounded-none border-0 bg-transparent p-0";

/** What it does in a window where something is given a name: it waits for you, writes along, and looks away from a key or a password. */
export const writingMood = (written: string, secret = ""): Figure => (secret ? "shy" : written.trim() ? "sign" : "login");

/**
 * Every small window in which something is named or typed: the mascot beside the title, the fields, one button. Enter saves. The first field
 * takes the focus itself (`autoFocus`), and an error stands under the field it is about; `error` is for one that is about none of them.
 */
export function WindowForm({
  mood,
  refused = false,
  title,
  description,
  error,
  submitLabel,
  ready,
  pending,
  onSubmit,
  onCancel,
  children,
}: {
  mood: Figure;
  /** The password was wrong: it shakes its head. */
  refused?: boolean;
  title: ReactNode;
  description?: ReactNode;
  error?: string | null | undefined;
  submitLabel: ReactNode;
  ready: boolean;
  pending: boolean;
  onSubmit: () => unknown;
  onCancel: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <>
      <FigureHeader mood={mood} refused={refused} title={title}>
        {description}
      </FigureHeader>
      <form
        className="flex min-w-0 flex-col gap-5"
        noValidate
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          // A window opened from a form is inside it for React.
          e.stopPropagation();
          if (ready && !pending) onSubmit();
        }}
      >
        {children}
        {error && <FieldError role="alert">{error}</FieldError>}
        <DialogFooter className={cn(QUIET_FOOTER, "max-sm:has-[>[data-control=button]:nth-child(2):last-child]:grid-cols-[auto_minmax(0,1fr)]")}>
          <Button type="button" variant="ghost" size="xl" disabled={pending} onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="xl" disabled={!ready} loading={pending}>
            {submitLabel}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
