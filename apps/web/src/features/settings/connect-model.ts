import {
  type ConnectInfo,
  type ConnectRoute,
  DOOR_WAYS,
  type DoorWay,
  HostedClientId,
  httpsAddress,
  MCP_CLIENTS,
  type McpClientId,
  validDestination,
} from "@diversify/shared";
import type { ApiKey } from "@/lib/types";

/** The setup guide (ADR 0030) without its looks: what the owner chose, as the address keeps it, and how far one has come. */

export const PLACES = ["computer", "app", "server"] as const;
export type Place = (typeof PLACES)[number];
export const APPS = [...HostedClientId.options, "other"] as const;
export type AppChoice = (typeof APPS)[number];
export type Via = "https" | "ssh";

export interface GuideState {
  where: Place;
  client: McpClientId;
  app: AppChoice;
  /** null: the owner didn't say, so the best way there is. */
  via: Via | null;
  ssh: string;
  machine: string;
  door: DoorWay;
  host: string;
  /** The name of the key the owner approved; empty: none yet. */
  key: string;
  /** When it was asked for, by the engine's clock: an older key of the same name proves nothing. */
  since: string;
}

export const NEW_GUIDE: GuideState = {
  where: "computer",
  client: "claude-code",
  app: "chatgpt",
  via: null,
  ssh: "",
  machine: "laptop",
  door: "funnel",
  host: "",
  key: "",
  since: "",
};

const FIELDS = Object.keys(NEW_GUIDE) as (keyof GuideState)[];
const oneOf = <T extends string>(all: readonly T[], value: string | null): T | null => all.find((x) => x === value) ?? null;

export function readGuide(search: string): GuideState {
  const q = new URLSearchParams(search);
  return {
    where: oneOf(PLACES, q.get("where")) ?? NEW_GUIDE.where,
    client: oneOf(MCP_CLIENTS, q.get("client")) ?? NEW_GUIDE.client,
    app: oneOf(APPS, q.get("app")) ?? NEW_GUIDE.app,
    via: oneOf(["https", "ssh"] as const, q.get("via")),
    ssh: q.get("ssh") ?? NEW_GUIDE.ssh,
    machine: q.get("machine") ?? NEW_GUIDE.machine,
    door: oneOf(DOOR_WAYS, q.get("door")) ?? NEW_GUIDE.door,
    host: q.get("host") ?? NEW_GUIDE.host,
    key: q.get("key") ?? NEW_GUIDE.key,
    since: q.get("since") ?? NEW_GUIDE.since,
  };
}

/** The query with the guide's part replaced; what isn't the guide's stays, and a default isn't written. */
export function writeGuide(search: string, state: GuideState): string {
  const q = new URLSearchParams(search);
  for (const name of FIELDS) {
    const value = state[name];
    if (value === null || value === NEW_GUIDE[name]) q.delete(name);
    else q.set(name, value);
  }
  const text = q.toString();
  return text ? `?${text}` : "";
}

/**
 * How the other computer reaches the engine. https only where the panel knows an address; it is offered first when the engine can
 * also give the computer its command, else SSH is, which installs nothing.
 */
export function chooseVia(chosen: Via | null, address: string | null, info: ConnectInfo): Via {
  if (address === null) return "ssh";
  return chosen ?? (info.clientPackage === null ? "ssh" : "https");
}

/** The route the lines are written for; null: something the owner has to type is still missing. */
export function guideRoute(where: "here" | "computer", via: Via, destination: string, origin: string, info: ConnectInfo): ConnectRoute | null {
  if (where === "here") return { via: "here" };
  const url = httpsAddress(origin, info);
  if (via === "https" && url !== null) return { via: "https", url };
  return validDestination(destination) ? { via: "ssh", destination } : null;
}

/** The client and the word for its computer in a request's or key's name (`codex-laptop@host`); null: not a name the guide's lines make. */
export function parseAsker(name: string): { client: McpClientId; word: string } | null {
  const [profile = ""] = name.split("@");
  const client = MCP_CLIENTS.find((id) => profile === id || profile.startsWith(`${id}-`));
  return client ? { client, word: profile.slice(client.length + 1) } : null;
}

/**
 * What the guide learns from the request it approved: a printed link arrives with no choice made. Only a line that reaches the engine
 * through the server names a computer; over https the name is the client's alone, and what was typed stays.
 */
export function afterApproval(state: GuideState, asker: string): Partial<GuideState> {
  const found = parseAsker(asker);
  return {
    ...(state.where === "app" && { where: "computer" }),
    ...(found && { client: found.client }),
    ...(found?.word && { machine: found.word, via: "ssh" }),
    ...(found && !found.word && state.via === "ssh" && { machine: "" }),
  };
}

const namedBy = (name: string, names: readonly string[]): boolean => names.some((n) => name === n || name.startsWith(`${n}@`));

/** The request that is most likely the one just pasted: by its name, else the newest that asks for a key. */
export function askingNow<T extends { name: string; grant: string }>(waiting: readonly T[], names: readonly string[]): T | null {
  const keys = waiting.filter((w) => w.grant === "key");
  return keys.find((w) => namedBy(w.name, names)) ?? keys[0] ?? null;
}

/** A key of the pasted line's name that wasn't there when the waiting began: it was approved somewhere else. */
export function approvedElsewhere(keys: readonly ApiKey[], before: ReadonlySet<string>, names: readonly string[]): ApiKey | null {
  return keys.find((k) => !before.has(k.id) && !k.remote && namedBy(k.name, names)) ?? null;
}

/** The approved key once it exists: the client has picked it up. */
export function collectedKey(keys: readonly ApiKey[], name: string, since: string): ApiKey | null {
  const from = Date.parse(since);
  return keys.find((k) => k.name === name && Date.parse(k.createdAt) >= from) ?? null;
}

/** The approved key once an AI client has called with it; a key alone is not a connection. */
export function connectedKey(keys: readonly ApiKey[], name: string, since: string): ApiKey | null {
  const key = collectedKey(keys, name, since);
  return key && key.agentSeenAt !== null && Date.parse(key.agentSeenAt) >= Date.parse(since) ? key : null;
}

export type StepState = "done" | "current" | "todo";
export type StepId = "install" | "ask" | "approve" | "add" | "try" | "door" | "code";
export interface GuideStep {
  id: StepId;
  state: StepState;
}

/** `with`: the step that is current along with this one, because nothing shows from here where one ends and the other begins. */
function ordered(steps: readonly { id: StepId; done: boolean; with?: StepId | undefined }[]): GuideStep[] {
  const next = steps.find((s) => !s.done);
  return steps.map((s) => ({ id: s.id, state: s.done ? "done" : s === next || s.id === next?.with ? "current" : "todo" }));
}

export function computerSteps(at: { install: boolean; add: boolean; asking: boolean; approved: boolean; connected: boolean }): GuideStep[] {
  return ordered([
    ...(at.install ? [{ id: "install" as const, done: at.asking || at.approved, with: "ask" as const }] : []),
    // The command stays open while its request is answered: the live line under it says who asks.
    { id: "ask", done: at.approved, with: at.asking ? "approve" : undefined },
    { id: "approve", done: at.approved },
    ...(at.add ? [{ id: "add" as const, done: at.connected, with: "try" as const }] : []),
    { id: "try", done: at.connected },
  ]);
}

/** `door`: nothing to open, still to be opened, or one the panel can't see opening (OpenAI's tunnel). */
export function appSteps(at: { door: "open" | "closed" | "unseen"; approved: boolean; connected: boolean }): GuideStep[] {
  return ordered([
    ...(at.door === "open" ? [] : [{ id: "door" as const, done: at.approved, with: at.door === "unseen" ? ("code" as const) : undefined }]),
    { id: "code", done: at.approved },
    { id: "try", done: at.connected },
  ]);
}

export type Trouble = "publickey" | "dockerDenied" | "dockerMissing" | "loopback" | "expired" | "already" | "silent";

/** What can go wrong on this way, said under the step that waits. */
export function troubles(route: "here" | Via): Trouble[] {
  return [
    ...(route === "ssh" ? (["publickey"] as const) : []),
    ...(route === "https" ? [] : (["dockerDenied", "dockerMissing"] as const)),
    ...(route === "here" ? [] : (["loopback"] as const)),
    "expired",
    "already",
    "silent",
  ];
}
