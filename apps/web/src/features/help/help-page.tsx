import { Link, useLocation, useParams } from "react-router";
import { ArrowLeftIcon, ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { Mascot } from "@/components/common/mascot";
import { PAGE } from "@/components/layout/frame";
import { useProviders } from "@/hooks/use-providers";
import { useT } from "@/lib/i18n";
import { describeProvider } from "@/features/settings/connections-text";
import { hostOf } from "@/features/settings/connections-model";
import { SURFACE } from "@/features/settings/settings-section";
import { cn } from "@/lib/utils";
import { ErrorCodesList } from "./error-codes-view";
import { backTarget, findTopic, HELP_TOPICS, stepKeys, topicText, type HelpTopic } from "./help-topics";

const BACK_LINK =
  "inline-flex w-fit items-center gap-1.5 rounded-lg py-1 pr-2 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60";
const EXTERNAL_LINK =
  "inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60";

/** The error codes' page: a list, not a step-by-step topic. */
const ERRORS = "errors";

/** /help and /help/:topic: short step lists instead of explanations on the settings pages. */
export default function HelpPage() {
  const { topic: id } = useParams();
  const topic = findTopic(id);
  return <div className={PAGE.narrow}>{id === ERRORS ? <ErrorsView /> : topic ? <TopicView topic={topic} /> : <HelpIndex />}</div>;
}

function BackLink() {
  const t = useT();
  const { state } = useLocation();
  const { topic: id } = useParams();
  return (
    <Link to={id === ERRORS ? backTarget(state, undefined, "/activity") : backTarget(state, findTopic(id))} className={BACK_LINK}>
      <ArrowLeftIcon className="size-4" aria-hidden="true" />
      {t("common.back")}
    </Link>
  );
}

function HelpIndex() {
  const t = useT();
  const { state } = useLocation();
  return (
    <>
      <header className="flex flex-col gap-3">
        <BackLink />
        <div className="flex items-end justify-between gap-4">
          <h1 className="text-2xl leading-tight font-semibold tracking-tight md:text-[1.75rem]">{t("help.title")}</h1>
          <Mascot mood="guest" live="once" className="-mt-10 -mr-1 -mb-2 size-20" />
        </div>
      </header>
      <ul className={cn(SURFACE, "divide-y divide-border/70")}>
        {HELP_TOPICS.map((topic) => (
          <li key={topic.id}>
            <IndexLink to={`/help/${topic.id}`} state={state} title={t(topicText(topic, "title"))} summary={t(topicText(topic, "summary"))} />
          </li>
        ))}
        <li>
          <IndexLink to={`/help/${ERRORS}`} state={state} title={t("help.errors.title")} summary={t("help.errors.summary")} />
        </li>
      </ul>
    </>
  );
}

function IndexLink({ to, state, title, summary }: { to: string; state: unknown; title: string; summary: string }) {
  return (
    <Link
      to={to}
      state={state}
      className="flex items-center gap-3 px-4 py-3.5 outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset sm:px-5"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-sm text-muted-foreground">{summary}</span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}

function ErrorsView() {
  const t = useT();
  return (
    <>
      <header className="flex flex-col gap-3">
        <BackLink />
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance md:text-[1.75rem]">{t("help.errors.title")}</h1>
          <p className="text-sm text-muted-foreground md:text-base">{t("help.errors.summary")}</p>
        </div>
      </header>
      <ErrorCodesList />
      <Link to="/help" className={cn(BACK_LINK, "pl-0")}>
        {t("help.allTopics")}
      </Link>
    </>
  );
}

function TopicView({ topic }: { topic: HelpTopic }) {
  const t = useT();
  const { state } = useLocation();
  return (
    <>
      <header className="flex flex-col gap-3">
        <BackLink />
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance md:text-[1.75rem]">{t(topicText(topic, "title"))}</h1>
          <p className="text-sm text-muted-foreground md:text-base">{t(topicText(topic, "summary"))}</p>
        </div>
      </header>
      <ol className={cn(SURFACE, "divide-y divide-border/70")}>
        {stepKeys(topic).map((key, i) => (
          <li key={key} className="flex items-start gap-3 px-4 py-3.5 text-sm sm:px-5">
            <span
              aria-hidden="true"
              className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground tabular-nums"
            >
              {i + 1}
            </span>
            <span className="min-w-0 pt-0.5">{t(key)}</span>
          </li>
        ))}
      </ol>
      {topic.id === "telegram" && (
        <a href="https://t.me/BotFather" target="_blank" rel="noreferrer noopener" className={EXTERNAL_LINK}>
          {t("help.open", { name: "@BotFather" })}
          <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{t("auth.picker.newTab")}</span>
        </a>
      )}
      {topic.id === "service-keys" && <ProviderLinks />}
      <Link to="/help" state={state} className={cn(BACK_LINK, "pl-0")}>
        {t("help.allTopics")}
      </Link>
    </>
  );
}

/** The providers' own sites, as the server lists them; nothing here is invented by the panel. */
function ProviderLinks() {
  const t = useT();
  const providers = useProviders();
  const keys = (providers.data?.items ?? []).filter((item) => item.kind === "key" && item.getItAt.startsWith("https://"));
  if (keys.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-base font-semibold tracking-tight">{t("help.providerSites")}</h2>
      <ul className="flex flex-col gap-1.5">
        {keys.map((item) => (
          <li key={item.id} className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span>{describeProvider(item, t).label}</span>
            <a href={item.getItAt} target="_blank" rel="noreferrer noopener" className={EXTERNAL_LINK}>
              {hostOf(item.getItAt)}
              <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
              <span className="sr-only">{t("auth.picker.newTab")}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
