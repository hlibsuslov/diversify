import { CopyTextButton } from "@/components/common/copy-button";
import { useT } from "@/lib/i18n";

/** The one-line setup for Claude Code. The key is a placeholder until a real one is passed in. */
export function McpSnippet({ apiKey }: { apiKey?: string }) {
  const t = useT();
  const url = typeof window === "undefined" ? "http://127.0.0.1:8787" : window.location.origin;
  const key = apiKey ?? "<your key>";
  const text = `claude mcp add diversify \\\n  --env DIVERSIFY_URL=${url} \\\n  --env DIVERSIFY_API_KEY=${key} \\\n  -- node /path/to/diversify/apps/mcp/src/main.ts`;
  const flag = "text-link";
  const keyClass = apiKey ? "break-all" : "rounded bg-warning-soft px-1 text-warning";
  return (
    <div className="flex flex-col gap-2">
      <figure className="overflow-hidden rounded-xl bg-card shadow-xs ring-1 ring-foreground/10">
        <figcaption className="flex items-center justify-between gap-3 border-b bg-muted/50 py-1.5 pr-1.5 pl-3.5">
          <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <img src="/services/claude.png" alt="" draggable={false} className="size-4" />
            {t("settings.mcp.client")}
          </span>
          <CopyTextButton value={text} variant="outline" size="default">
            {t("common.copy")}
          </CopyTextButton>
        </figcaption>
        <pre
          tabIndex={0}
          className="overflow-x-auto rounded-b-xl px-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset py-3.5 font-mono text-xs leading-[1.7] sm:text-[0.8125rem]"
          aria-label={t("settings.mcp.commandLabel")}
        >
          <span className="font-semibold">claude mcp add diversify</span> <span className="text-muted-foreground">\</span>
          {"\n  "}
          <span className={flag}>--env</span> DIVERSIFY_URL={url} <span className="text-muted-foreground">\</span>
          {"\n  "}
          <span className={flag}>--env</span> DIVERSIFY_API_KEY=<span className={keyClass}>{key}</span> <span className="text-muted-foreground">\</span>
          {"\n  "}
          <span className={flag}>--</span> node /path/to/diversify/apps/mcp/src/main.ts
        </pre>
      </figure>
      <p className="text-xs text-muted-foreground">{t("settings.mcp.note")}</p>
    </div>
  );
}
