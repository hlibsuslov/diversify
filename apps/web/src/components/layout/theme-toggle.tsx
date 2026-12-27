import { MoonIcon, SunIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";

/** One-tap light/dark switch for the sign-in and vault screens (inside the app it is in Settings, Account). */
export function ThemeToggle() {
  const { resolved, setTheme } = useTheme();
  const t = useT();
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-label={resolved === "dark" ? t("theme.toLight") : t("theme.toDark")}
      onClick={() => setTheme(resolved === "dark" ? "light" : "dark")}
    >
      {resolved === "dark" ? <MoonIcon /> : <SunIcon />}
    </Button>
  );
}
