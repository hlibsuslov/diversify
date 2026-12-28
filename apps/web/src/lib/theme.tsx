import { createContext, use, useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { readStored as readSetting } from "@diversify/shared";

export type Theme = "light" | "dark" | "system";
/** Also read by the inline script in index.html, which moves a value saved as "accrue-theme" before the first paint. */
const STORAGE_KEY = "diversify-theme";

export const PALETTES = ["cobalt", "graphite", "jade", "iris"] as const;
export type Palette = (typeof PALETTES)[number];
type Mode = "light" | "dark";

function readPalette(mode: Mode): Palette {
  try {
    const saved = localStorage.getItem("diversify-palette-" + mode);
    return PALETTES.find((id) => id === saved) ?? "cobalt";
  } catch {
    return "cobalt";
  }
}

interface ThemeContextValue {
  theme: Theme;
  resolved: Mode;
  palette: Palette;
  setPalette: (palette: Palette) => void;
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStored(): Theme {
  try {
    const v = readSetting(localStorage, STORAGE_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function systemPrefersDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(readStored);
  const [palettes, setPalettes] = useState(() => ({ light: readPalette("light"), dark: readPalette("dark") }));
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolved = theme === "system" ? (systemDark ? "dark" : "light") : theme;

  const palette = palettes[resolved];
  const setPalette = useCallback(
    (next: Palette) => {
      setPalettes((prev) => ({ ...prev, [resolved]: next }));
      try {
        localStorage.setItem("diversify-palette-" + resolved, next);
      } catch {
        // Keep the in-memory choice when browser storage is blocked.
      }
    },
    [resolved],
  );

  useLayoutEffect(() => {
    document.documentElement.dataset.palette = palette;
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }, [resolved, palette]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage can be blocked; the theme still applies for this session.
    }
  }, []);

  const value = useMemo(() => ({ theme, resolved, setTheme, palette, setPalette }), [theme, resolved, setTheme, palette, setPalette]);
  return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function useTheme(): ThemeContextValue {
  const ctx = use(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
