import { Whoami } from "@diversify/shared";
import type { DiversifyClient } from "./client.ts";
import type { Scope } from "./toolkit.ts";

/** The key's scope as the server sees it, or null when the server can't be asked now (not up yet, unreachable). */
export async function readScope(api: DiversifyClient, timeoutMs = 3_000): Promise<Scope | null> {
  try {
    return (await api.get("/api/whoami", Whoami, { timeoutMs })).scope;
  } catch {
    return null;
  }
}
