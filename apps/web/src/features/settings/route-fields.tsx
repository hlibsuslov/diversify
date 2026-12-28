import { type ConnectInfo, validDestination } from "@diversify/shared";
import { useQuery } from "@tanstack/react-query";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { qk } from "@/lib/query-keys";
import type { Via } from "./connect-model";

export const DOCS = "https://github.com/hlibsuslov/diversify/blob/main/docs/";

export const useConnectInfo = () => useQuery({ queryKey: qk.connectInfo, queryFn: () => api.get<ConnectInfo>("/auth/device/connect-info") });

export function DocsLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="rounded-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      {children}
    </a>
  );
}

interface Props {
  /** Starts the ids of its fields. */
  id: string;
  via: Via;
  onVia: (via: Via) => void;
  /** The https address another computer can use; null: SSH is the only way. */
  address: string | null;
  ssh: string;
  onSsh: (value: string) => void;
}

/** How the other computer reaches the server, and for SSH what to sign in as. */
export function RouteFields({ id, via, onVia, address, ssh, onSsh }: Props) {
  const t = useT();
  return (
    <>
      {address === null ? (
        <p className="text-sm text-muted-foreground">
          {t("settings.guide.noHttps")} <DocsLink href={`${DOCS}CONNECT_AI.md`}>{t("settings.guide.noHttpsHow")}</DocsLink>
        </p>
      ) : (
        <Field>
          <FieldLabel id={`${id}-via`}>{t("settings.guide.via")}</FieldLabel>
          <SegmentedControl aria-labelledby={`${id}-via`} value={via} onValueChange={(v) => onVia(v as Via)} width="full" className="sm:w-fit">
            <SegmentedControlItem value="https">HTTPS</SegmentedControlItem>
            <SegmentedControlItem value="ssh">SSH</SegmentedControlItem>
          </SegmentedControl>
        </Field>
      )}
      {via === "ssh" && <SshField id={id} ssh={ssh} onSsh={onSsh} />}
    </>
  );
}

/** What to sign in as over SSH. */
export function SshField({ id, ssh, onSsh }: Pick<Props, "id" | "ssh" | "onSsh">) {
  const t = useT();
  const bad = ssh !== "" && !validDestination(ssh);
  return (
    <Field data-invalid={bad || undefined}>
      <FieldLabel htmlFor={`${id}-ssh`}>{t("settings.guide.ssh")}</FieldLabel>
      <Input
        id={`${id}-ssh`}
        size="lg"
        value={ssh}
        placeholder="user@server"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        data-1p-ignore
        data-lpignore="true"
        onChange={(e) => onSsh(e.target.value.trim())}
        aria-invalid={bad || undefined}
        aria-describedby={`${id}-ssh-note`}
        className="font-mono"
      />
      <div id={`${id}-ssh-note`}>
        {bad ? <FieldError>{t("settings.guide.sshBad")}</FieldError> : <FieldDescription>{t("settings.guide.sshHelp")}</FieldDescription>}
      </div>
    </Field>
  );
}
