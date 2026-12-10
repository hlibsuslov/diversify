import { useT } from "@/lib/i18n";

/** The recovery phrase as a numbered grid, easy to copy by hand onto paper. */
export function WordGrid({ words }: { words: string[] }) {
  const t = useT();
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label={t("wallets.security.seed.gridLabel")}>
      {words.map((w, i) => (
        <li key={i} className="flex items-baseline gap-2 rounded-md border bg-muted/50 px-2.5 py-1.5">
          <span className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
          <span className="font-mono text-sm select-all">{w}</span>
        </li>
      ))}
    </ol>
  );
}
