import { type ReactNode, useState } from "react";
import { MCP_CLIENT_FILES, MCP_CLIENT_NAMES, MCP_CLIENTS, type McpClientId } from "@diversify/shared";
import { CopyTextButton } from "@/components/common/copy-button";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/lib/i18n";
import { HOST_PLACEHOLDER, KEY_PLACEHOLDER, mcpCommands, mcpTemplate, PATH_PLACEHOLDER } from "./integrations-model";

const PLACEHOLDERS = new RegExp(`(${[KEY_PLACEHOLDER, PATH_PLACEHOLDER, HOST_PLACEHOLDER].map((p) => p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|")})`);
const INSTALL = 'ln -s "$PWD/bin/diversify" ~/.local/bin/diversify';

/** Text to copy, with what still has to be filled in marked. */
function Snippet({ caption, label, text }: { caption: string; label: string; text: string }) {
  const t = useT();
  return (
    <figure className="overflow-hidden rounded-xl bg-card shadow-xs ring-1 ring-foreground/10">
      <figcaption className="flex items-center justify-between gap-3 border-b bg-muted/50 py-1.5 pr-1.5 pl-3.5">
        <span className="min-w-0 truncate text-sm font-medium text-muted-foreground">{caption}</span>
        <CopyTextButton value={text} variant="outline" size="default">
          {t("settings.mcp.copy")}
        </CopyTextButton>
      </figcaption>
      <pre
        tabIndex={0}
        className="overflow-x-auto rounded-b-xl px-4 py-3.5 font-mono text-xs leading-[1.7] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset sm:text-[0.8125rem]"
        aria-label={label}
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
  );
}

/** One numbered step of the way in: what to do, then the thing to do it with. */
function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 gap-y-2">
      <span className="grid size-7 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground tabular-nums" aria-hidden="true">
        {n}
      </span>
      <span className="self-center text-sm font-medium">{title}</span>
      <div className="col-start-2 flex min-w-0 flex-col gap-2 max-sm:col-span-2 max-sm:col-start-1">{children}</div>
    </li>
  );
}

/**
 * How to connect an AI client: one command that asks for the key itself, and (`children`) where its code goes. The panel never writes a live key into a text to copy, so it can't
 * reach the shell history from here.
 */
export function McpSnippet({ children }: { children?: ReactNode }) {
  const t = useT();
  const [client, setClient] = useState<McpClientId>("claude-code");
  const name = MCP_CLIENT_NAMES[client];
  const url = typeof window === "undefined" ? "http://127.0.0.1:8787" : window.location.origin;
  const { here, elsewhere } = mcpCommands(client);

  return (
    <div className="flex flex-col gap-3">
      <Select value={client} onValueChange={(v) => setClient(v as McpClientId)}>
        <SelectTrigger className="w-full sm:w-56" aria-label={t("settings.mcp.client")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {MCP_CLIENTS.map((c) => (
            <SelectItem key={c} value={c}>
              {MCP_CLIENT_NAMES[c]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ol className="flex flex-col gap-4">
        <Step n={1} title={t("settings.mcp.step1")}>
          <Snippet caption={t("settings.mcp.terminalHere")} label={t("settings.mcp.commandLabel", { client: name })} text={here} />
        </Step>
        <Step n={2} title={t("settings.mcp.step2")}>
          {children}
          <p className="text-sm text-muted-foreground">{t("settings.mcp.note")}</p>
        </Step>
      </ol>
      <ExpandableDetails summary={t("settings.mcp.elsewhere")}>
        <div className="flex flex-col gap-3">
          <Snippet caption={t("settings.mcp.terminalHere")} label={t("settings.mcp.elsewhereLabel", { client: name })} text={elsewhere} />
          <p className="text-sm text-muted-foreground">{t("settings.mcp.elsewhereNote")}</p>
        </div>
      </ExpandableDetails>
      <ExpandableDetails summary={t("settings.mcp.noCommand")}>
        <div className="flex flex-col gap-3">
          <Snippet caption={t("settings.mcp.installCaption")} label={t("settings.mcp.installCaption")} text={INSTALL} />
          <p className="text-sm text-muted-foreground">{t("settings.mcp.byHandNote")}</p>
          <Snippet
            caption={MCP_CLIENT_FILES[client] ?? t("settings.mcp.terminal")}
            label={t("settings.mcp.byHandLabel", { client: name })}
            text={mcpTemplate(client, url)}
          />
        </div>
      </ExpandableDetails>
    </div>
  );
}
