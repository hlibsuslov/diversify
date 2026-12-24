import { Whoami } from "@diversify/shared";
import { DiversifyApiError, type DiversifyClient } from "./client.ts";
import type { Scope } from "./toolkit.ts";

/** The key's scope as the server sees it; `refused` for a key it does not take; null when it can't be asked now (not up yet, unreachable). */
export async function checkKey(api: DiversifyClient, timeoutMs = 3_000): Promise<Scope | "refused" | null> {
  try {
    return (await api.get("/api/whoami", Whoami, { timeoutMs })).scope;
  } catch (error) {
    return error instanceof DiversifyApiError && error.kind === "auth" ? "refused" : null;
  }
}

/** The key's scope, or null when it is not known. */
export async function readScope(api: DiversifyClient): Promise<Scope | null> {
  const scope = await checkKey(api);
  return scope === "refused" ? null : scope;
}
