import { EyeIcon, EyeOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/lib/i18n";
import { usePrivacy, usePrivacyShortcut } from "@/lib/privacy";

/** Hides balances, amounts, addresses and QR codes for screen sharing (Ctrl/Cmd + Shift + H). */
export function PrivacyToggle() {
  const t = useT();
  const [on, setOn] = usePrivacy();
  usePrivacyShortcut();
  const label = on ? t("privacy.show") : t("privacy.hide");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-pressed={on}
          aria-label={label}
          onClick={() => setOn(!on)}
          className={on ? "text-primary" : "text-muted-foreground"}
        >
          {on ? <EyeOffIcon /> : <EyeIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label} <kbd className="ml-1 text-[10px] opacity-70">Ctrl⇧H</kbd>
      </TooltipContent>
    </Tooltip>
  );
}
