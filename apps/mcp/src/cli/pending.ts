import { ApiKeyScope, DeviceLoginStarted } from "@diversify/shared";
import { z } from "zod";
import type { ConfigFiles } from "./credentials.ts";

/** The keys asked for and not approved yet, one per profile and engine. Holds the secret that collects the key, so only this user reads it. */
const FILE = "pending.json";
const Request = DeviceLoginStarted.extend({ scope: ApiKeyScope });
export type PendingRequest = z.infer<typeof Request>;
const Kept = z.object({ version: z.literal(1), requests: z.record(z.string(), Request) });
type Requests = z.infer<typeof Kept>["requests"];

const idOf = (baseUrl: string, profile: string) => `${profile}@${baseUrl}`;

/** Only what can still be approved. A damaged file is worth nothing: a new code is asked for. */
function load(files: ConfigFiles): Requests {
  const text = files.read(FILE);
  if (text === null) return {};
  try {
    const { requests } = Kept.parse(JSON.parse(text));
    return Object.fromEntries(Object.entries(requests).filter(([, r]) => Date.parse(r.expiresAt) > Date.now()));
  } catch {
    return {};
  }
}
const save = (files: ConfigFiles, requests: Requests) => files.write(FILE, `${JSON.stringify({ version: 1, requests }, null, 2)}\n`);

export const pendingRequest = (files: ConfigFiles, baseUrl: string, profile: string): PendingRequest | null => {
  const all = load(files);
  const id = idOf(baseUrl, profile);
  return Object.hasOwn(all, id) ? all[id]! : null;
};

export const keepRequest = (files: ConfigFiles, baseUrl: string, profile: string, request: PendingRequest): void =>
  save(files, { ...load(files), [idOf(baseUrl, profile)]: request });

/** Whether there was one. */
export function forgetRequest(files: ConfigFiles, baseUrl: string, profile: string): boolean {
  const { [idOf(baseUrl, profile)]: mine, ...others } = load(files);
  if (mine) save(files, others);
  return mine !== undefined;
}
