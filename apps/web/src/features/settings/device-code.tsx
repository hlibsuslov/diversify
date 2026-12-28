import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { DeviceGrant, DeviceLoginRequest } from "@diversify/shared";
import { useMutation } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { useNavigate } from "react-router";
import { CodeField } from "@/components/common/code-field";
import { Button } from "@/components/ui/button";
import type { CodeStatus } from "@/components/ui/code-input";
import { api, ApiError } from "@/lib/api";
import { codeLength, DEVICE_CODE, formatCode, typedCode } from "@/lib/code-entry";
import { useT } from "@/lib/i18n";
import { pageFor } from "./terminal-code";

export type DeviceAsking = DeviceLoginRequest & { userCode: string };
/** A changed character of a full code goes by itself too, once there was time to change another. */
const MENDED_MS = 900;
/** The found code is seen before the question about it opens over it. */
const FOUND_MS = 420;

/**
 * A terminal's code on its way in: typed or linked, looked up, then who asks. Looking up gives nothing to anyone: that takes the
 * owner's yes in the question that follows. A code of the other kind goes to its own page.
 */
export function useDeviceCode(grant: DeviceGrant, linked: string | null = null) {
  const navigate = useNavigate();
  const [code, setCode] = useState(() => typedCode(linked ?? "", DEVICE_CODE));
  const [asking, setAsking] = useState<DeviceAsking | null>(null);
  /** Who was let in last, until the next code. */
  const [done, setDone] = useState<string | null>(null);
  const look = useMutation({
    meta: { silent: true },
    mutationFn: (userCode: string) => api.post<DeviceLoginRequest>("/auth/device/lookup", { userCode }),
    onSuccess: (found, userCode) => {
      if (found.grant !== grant) void navigate(pageFor(found.grant, userCode));
    },
  });
  const { data, variables, mutate, reset } = look;
  const [mended, setMended] = useState<string | null>(null);
  useEffect(() => {
    if (!mended) return;
    const timer = setTimeout(() => {
      setMended(null);
      mutate(formatCode(mended, DEVICE_CODE));
    }, MENDED_MS);
    return () => clearTimeout(timer);
  }, [mended, mutate]);
  const found = data?.grant === grant ? data : null;
  useEffect(() => {
    if (!found || !variables) return;
    const timer = setTimeout(() => setAsking({ ...found, userCode: variables }), FOUND_MS);
    return () => clearTimeout(timer);
  }, [found, variables]);

  const status: CodeStatus = look.isPending ? "checking" : look.isError ? "error" : found ? "success" : "idle";
  return {
    code,
    status,
    error: look.error,
    found,
    asking,
    done,
    /** Nothing will happen to a full code by itself: it came by a link, its question was closed, or the server didn't answer. */
    waits: code.length === codeLength(DEVICE_CODE) && mended === null && (status === "idle" || (look.isError && !unknownCode(look.error))),
    type: (next: string) => {
      setCode(next);
      setMended(next.length === codeLength(DEVICE_CODE) ? next : null);
      if (status !== "idle") reset();
    },
    /** `next`: the code as it was just typed, before it is in the state. */
    lookUp: (next: string) => {
      setCode(typedCode(next, DEVICE_CODE));
      setMended(null);
      mutate(formatCode(typedCode(next, DEVICE_CODE), DEVICE_CODE));
    },
    /** The question was closed without a yes: the code stays. */
    close: () => {
      setAsking(null);
      reset();
    },
    finish: (name: string) => {
      setAsking(null);
      reset();
      setCode("");
      setDone(name);
    },
    another: () => setDone(null),
  };
}

const unknownCode = (error: Error | null) => error instanceof ApiError && error.code === "unknown_code";

interface FormProps {
  id: string;
  label: string;
  device: ReturnType<typeof useDeviceCode>;
  texts: { after: string; next: string; unknownCode: string; done: (name: string) => string };
  compact?: boolean;
}

/** The cells and what becomes of the code. Typed or pasted in full it goes by itself; the button shows only for one that waits. */
export function DeviceCodeForm({ id, label, device, texts, compact }: FormProps) {
  const t = useT();
  const { code, status, error, found, done } = device;
  const input = useRef<HTMLInputElement>(null);
  const full = code.length === codeLength(DEVICE_CODE);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (full && (status === "idle" || status === "error")) device.lookUp(code);
    else input.current?.focus();
  }

  if (done !== null)
    return (
      <Done text={texts.done(done)}>
        <Button
          type="button"
          variant="ghost"
          size="default"
          className="text-muted-foreground max-sm:-ml-3 sm:-mr-3"
          onClick={() => {
            device.another();
            requestAnimationFrame(() => input.current?.focus());
          }}
        >
          {t("common.code.another")}
        </Button>
      </Done>
    );
  return (
    <form onSubmit={submit} noValidate>
      <CodeField
        id={id}
        format={DEVICE_CODE}
        label={label}
        hideLabel
        compact={compact}
        value={code}
        onChange={device.type}
        onComplete={device.lookUp}
        status={status}
        next={texts.after}
        problem={error && (unknownCode(error) ? texts.unknownCode : error.message)}
        found={found ? t("common.code.found", { name: found.name }) : undefined}
        inputRef={input}
      >
        {device.waits && (
          <Button type="submit" size={compact ? "lg" : "xl"} className="min-w-40 animate-in self-center fade-in">
            {texts.next}
          </Button>
        )}
      </CodeField>
    </form>
  );
}

/** Where the cells were, once the owner said yes. */
function Done({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="flex min-h-13 animate-in gap-4 fade-in sm:items-center">
      <span className="grid size-9 shrink-0 animate-ring-in place-items-center rounded-full bg-success-soft text-success">
        <CheckIcon className="size-5 [&>path]:animate-check-draw" aria-hidden="true" />
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4">
        <p role="status" className="flex min-h-9 min-w-0 flex-1 basis-40 items-center text-sm font-medium wrap-anywhere">
          {text}
        </p>
        {children}
      </div>
    </div>
  );
}
