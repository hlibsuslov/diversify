import { useState } from "react";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { CopyTextButton } from "@/components/common/copy-button";
import { useT, type MessageKey } from "@/lib/i18n";
import { KEY_PLACEHOLDER, mcpTemplate, PATH_PLACEHOLDER, type McpClient } from "./integrations-model";

const CLIENTS: { value: McpClient; label: MessageKey; caption: MessageKey; note: MessageKey }[] = [
  { value: "claude-code", label: "settings.mcp.clientCode", caption: "settings.mcp.captionCode", note: "settings.mcp.noteCode" },
  { value: "claude-desktop", label: "settings.mcp.clientDesktop", caption: "settings.mcp.captionDesktop", note: "settings.mcp.noteDesktop" },
];

const PLACEHOLDERS = new RegExp(`(${[KEY_PLACEHOLDER, PATH_PLACEHOLDER].map((p) => p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|")})`);

/**
 * How to register the MCP server with the chosen client. Always a template: the key is a placeholder the owner fills in, so
 * the panel never writes a live key into a command (and the shell history) and copying can't fail into creating one.
 */
export function McpSnippet() {
  const t = useT();
  const [client, setClient] = useState<McpClient>("claude-code");
  const chosen = CLIENTS.find((c) => c.value === client) ?? CLIENTS[0]!;
  const url = typeof window === "undefined" ? "http://127.0.0.1:8787" : window.location.origin;
  const text = mcpTemplate(client, url);

  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        role="radiogroup"
        aria-label={t("settings.mcp.client")}
        value={client}
        onValueChange={(v) => setClient(v as McpClient)}
        className="w-full sm:w-fit"
      >
        {CLIENTS.map((c) => (
          <SegmentedControlItem key={c.value} value={c.value}>
            {t(c.label)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <figure className="overflow-hidden rounded-xl bg-card shadow-xs ring-1 ring-foreground/10">
        <figcaption className="flex items-center justify-between gap-3 border-b bg-muted/50 py-1.5 pr-1.5 pl-3.5">
          <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
            <img src="/services/claude.png" alt="" draggable={false} className="size-4" />
            <span className="truncate">{t(chosen.caption)}</span>
          </span>
          <CopyTextButton value={text} variant="outline" size="default">
            {t("settings.mcp.copy")}
          </CopyTextButton>
        </figcaption>
        <pre
          tabIndex={0}
          className="overflow-x-auto rounded-b-xl px-4 py-3.5 font-mono text-xs leading-[1.7] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset sm:text-[0.8125rem]"
          aria-label={t("settings.mcp.commandLabel", { client: t(chosen.label) })}
        >
          {text.split(PLACEHOLDERS).map((part, i) =>
            i % 2 === 1 ? (
              <mark key={i} className="rounded bg-warning-soft px-1 text-warning">
                {part}
              </mark>
            ) : (
              part
            ),
          )}
        </pre>
      </figure>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
        <li>{t(chosen.note)}</li>
        <li>{t("settings.mcp.keyNote")}</li>
        <li>{t("settings.mcp.check")}</li>
      </ul>
    </div>
  );
}
