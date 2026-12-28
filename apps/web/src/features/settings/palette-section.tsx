import { useId } from "react";
import { MonitorIcon, MoonIcon, PaletteIcon, SunIcon } from "lucide-react";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useT } from "@/lib/i18n";
import { PALETTES, useTheme, type Theme } from "@/lib/theme";

const modes = [
  ["light", SunIcon],
  ["dark", MoonIcon],
  ["system", MonitorIcon],
] as const;

export function PaletteSection() {
  const { theme, resolved, setTheme, palette, setPalette } = useTheme();
  const t = useT();
  const name = useId();
  return (
    <section id="palettes" aria-label={t("theme.palettes")} className="flex scroll-mt-24 flex-col gap-2 px-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
          <PaletteIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          {t("theme.palettes")}
        </h2>
        <SegmentedControl size="sm" aria-label={t("theme.title")} value={theme} onValueChange={(value) => setTheme(value as Theme)}>
          {modes.map(([mode, Icon]) => (
            <SegmentedControlItem key={mode} value={mode}>
              <Icon aria-hidden="true" />
              {t(`theme.${mode}`)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <div role="radiogroup" aria-label={t(`theme.${resolved}`)} className="flex justify-between gap-1 sm:justify-start sm:gap-7">
        {PALETTES.map((id) => (
          <label
            key={id}
            className="relative flex min-h-11 cursor-pointer flex-col items-center justify-center gap-2 py-1.5 text-xs text-muted-foreground hover:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-ring has-checked:underline underline-offset-4 decoration-primary has-checked:font-medium has-checked:text-foreground sm:flex-row sm:gap-2.5 sm:text-sm"
          >
            <input
              type="radio"
              name={name}
              value={id}
              checked={palette === id}
              onChange={() => setPalette(id)}
              className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
            />
            <span data-palette-preview="" data-palette={id} aria-hidden="true" className="flex -space-x-1.5">
              {["bg-background", "bg-accent", "bg-chart-3", "bg-primary"].map((color) => (
                <span key={color} className={`size-4.5 rounded-full border border-foreground/20 sm:size-5 ${color}`} />
              ))}
            </span>
            <span translate="no" className="capitalize">
              {id}
            </span>
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {theme === "system" && <strong className="font-medium text-foreground">{t(`theme.${resolved}`)} · </strong>}
        {t("theme.paletteHelp")}
      </p>
    </section>
  );
}
