import { useT } from "@/lib/i18n";

/**
 * The recovery phrase as a numbered grid, easy to copy by hand onto paper. `hidden` keeps the numbered layout but leaves
 * the words out of the page entirely (not blurred), so nothing readable sits in the DOM, a screenshot or a test artifact.
 */
export function WordGrid({ words, hidden = false }: { words: string[]; hidden?: boolean }) {
  const t = useT();
  return (
    <ol
      className="grid grid-cols-2 gap-2 sm:grid-cols-3"
      aria-label={hidden ? t("wallets.security.seed.gridHiddenLabel") : t("wallets.security.seed.gridLabel")}
      data-hidden={hidden || undefined}
    >
      {words.map((w, i) => (
        <li key={i} className="flex items-baseline gap-2 rounded-md border bg-muted/50 px-2.5 py-1.5">
          <span className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
          {hidden ? (
            <span className="font-mono text-sm tracking-widest text-muted-foreground/60" aria-hidden="true">
              ••••••
            </span>
          ) : (
            <span className="font-mono text-sm select-all">{w}</span>
          )}
        </li>
      ))}
    </ol>
  );
}
