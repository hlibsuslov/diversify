import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

interface Strength {
  score: 0 | 1 | 2 | 3 | 4;
}

const LABEL: Record<Strength["score"], MessageKey | null> = {
  0: null,
  1: "auth.password.weak",
  2: "auth.password.fair",
  3: "auth.password.good",
  4: "auth.password.strong",
};

/** Cheap local heuristic: length dominates, character variety adds a little. Not a security guarantee. */
export function measureStrength(pw: string): Strength {
  if (pw.length === 0) return { score: 0 };
  let score = 0;
  if (pw.length >= 12) score++;
  if (pw.length >= 16) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++;
  if (pw.length < 12 || new Set(pw).size < 6) score = Math.min(score, 1);
  return { score: Math.min(4, Math.max(1, score)) as Strength["score"] };
}

const BAR = ["bg-muted", "bg-destructive", "bg-warning", "bg-info", "bg-success"] as const;

export function PasswordStrength({ password }: { password: string }) {
  const t = useT();
  const { score } = measureStrength(password);
  const labelKey = LABEL[score];
  return (
    <div className="flex items-center gap-3" aria-live="polite">
      <div className="flex flex-1 gap-1" aria-hidden="true">
        {[1, 2, 3, 4].map((i) => (
          <span key={i} className={cn("h-1 flex-1 rounded-full", i <= score ? BAR[score] : "bg-muted")} />
        ))}
      </div>
      <span className="w-16 text-xs text-muted-foreground">{labelKey ? t(labelKey) : ""}</span>
    </div>
  );
}
