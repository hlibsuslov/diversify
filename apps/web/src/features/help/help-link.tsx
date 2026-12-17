import { Link, useLocation } from "react-router";
import { CircleHelpIcon } from "lucide-react";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { HelpTopicId } from "./help-topics";

/**
 * The one small way into a how-to page, in place of an explanation on the spot. Remembers the page it was opened from,
 * so the help page's Back returns there.
 */
export function HelpLink({ topic, label = "help.howToGetIt", className }: { topic: HelpTopicId; label?: MessageKey; className?: string }) {
  const t = useT();
  const { pathname, search, hash } = useLocation();
  return (
    <Link
      to={`/help/${topic}`}
      state={{ from: pathname + search + hash }}
      className={cn(
        "inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60",
        className,
      )}
    >
      <CircleHelpIcon className="size-4 shrink-0" aria-hidden="true" />
      {t(label)}
    </Link>
  );
}
