import { useState, type ReactNode, type SyntheticEvent } from "react";
import { ArrowUpRightIcon, GlobeIcon, ScanSearchIcon, SettingsIcon, SparklesIcon, type LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useSources } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { aiAssistantName, aiReviewUrl, contractLinks, isCheckable, serviceIconSrc, type CheckableToken, type ContractLink } from "@/lib/token-check";
import { cn } from "@/lib/utils";

const NEW_TAB = { target: "_blank", rel: "noreferrer noopener" } as const;

function useLinkLabel() {
  const t = useT();
  return (link: ContractLink) => (link.id === "code" ? t("tokens.check.code", { name: link.name }) : link.name);
}

/** The site's own icon from public/services (saved once, never fetched from a third party); a generic one when there is none. */
export function ServiceIcon({ name, fallback: Fallback = GlobeIcon }: { name: string; fallback?: LucideIcon }) {
  const src = serviceIconSrc(name);
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <Fallback className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
  return (
    <img src={src} alt="" width={16} height={16} decoding="async" className="size-4 shrink-0 rounded-[3px] object-contain" onError={() => setFailed(true)} />
  );
}

/** One line: icon, name, and a faint arrow that says the link leaves the app. */
function CheckLink({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  const t = useT();
  return (
    <a
      href={href}
      {...NEW_TAB}
      className="group/link flex h-9 min-w-0 items-center gap-2.5 rounded-md border bg-card px-2.5 text-sm outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {children}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ArrowUpRightIcon
        className="size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover/link:text-foreground group-focus-visible/link:text-foreground"
        aria-hidden="true"
      />
      <span className="sr-only">{t("tokens.check.newTab")}</span>
    </a>
  );
}

/** "Ask AI" plus the explorer and on-chain checkers for one token, as the owner set them up. Renders nothing for the simulator. The caller places the settings gear (SourcesGear) beside its heading. */
export function ContractCheck({ token, className }: { token: CheckableToken; className?: string }) {
  const t = useT();
  const label = useLinkLabel();
  const sources = useSources();
  if (!isCheckable(token.chain)) return null;
  const links = contractLinks(token, sources.checkers);
  const ai = aiReviewUrl(token, sources);
  const aiName = aiAssistantName(sources.aiAssistant);
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <p className="text-xs text-muted-foreground">{t("tokens.check.hint")}</p>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {ai && (
          <CheckLink href={ai} label={t("settings.sources.askAi", { name: aiName })}>
            <ServiceIcon name={aiName} fallback={SparklesIcon} />
          </CheckLink>
        )}
        {links.map((link) => (
          <CheckLink key={link.id} href={link.url} label={label(link)}>
            <ServiceIcon name={link.name} />
          </CheckLink>
        ))}
      </div>
    </div>
  );
}

/** Events in a portaled menu still bubble through React parents; keep them from selecting the row the menu sits in. */
const keepInside = (e: SyntheticEvent) => e.stopPropagation();

/** The checker links as menu items, for any dropdown (the compact menu below, a row's "more" menu). */
export function ContractCheckItems({ token }: { token: CheckableToken }) {
  const t = useT();
  const label = useLinkLabel();
  const sources = useSources();
  if (!isCheckable(token.chain)) return null;
  const links = contractLinks(token, sources.checkers);
  const ai = aiReviewUrl(token, sources);
  const aiName = aiAssistantName(sources.aiAssistant);
  return (
    <>
      {ai && (
        <>
          <DropdownMenuItem asChild>
            <a href={ai} {...NEW_TAB}>
              <ServiceIcon name={aiName} fallback={SparklesIcon} />
              <span className="flex-1">{t("settings.sources.askAi", { name: aiName })}</span>
              <ArrowUpRightIcon className="size-3.5 text-muted-foreground/60" aria-hidden="true" />
            </a>
          </DropdownMenuItem>
          {links.length > 0 && <DropdownMenuSeparator />}
        </>
      )}
      {links.map((link) => (
        <DropdownMenuItem key={link.id} asChild>
          <a href={link.url} {...NEW_TAB}>
            <ServiceIcon name={link.name} />
            <span className="flex-1">{label(link)}</span>
            <ArrowUpRightIcon className="size-3.5 text-muted-foreground/60" aria-hidden="true" />
          </a>
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild className="text-muted-foreground">
        <Link to="/settings/sources#checkers">
          <SettingsIcon />
          {t("settings.sources.gear.checkers")}
        </Link>
      </DropdownMenuItem>
    </>
  );
}

/** The same links in a compact menu, for rows (token picker, basket items). Safe to put inside a selectable row. */
export function ContractCheckMenu({ token, iconOnly = false }: { token: CheckableToken; iconOnly?: boolean }) {
  const t = useT();
  if (!isCheckable(token.chain)) return null;
  const name = t("tokens.check.menuLabel", { symbol: token.symbol });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={iconOnly ? "icon-xs" : "xs"}
          className="text-muted-foreground"
          aria-label={iconOnly ? name : undefined}
          title={iconOnly ? name : undefined}
          onClick={keepInside}
          onKeyDown={keepInside}
        >
          <ScanSearchIcon data-icon={iconOnly ? undefined : "inline-start"} />
          {!iconOnly && t("tokens.check.title")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-48" onClick={keepInside} onKeyDown={keepInside}>
        <ContractCheckItems token={token} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
