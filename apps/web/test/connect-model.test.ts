/** The setup guide's logic: what it keeps in the address, which way it offers, and when it may say "connected". */
import { type ConnectInfo, NO_KEY_BOUNDS } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import {
  appSteps,
  askingNow,
  chooseVia,
  computerSteps,
  connectedKey,
  guideRoute,
  NEW_GUIDE,
  readGuide,
  troubles,
  writeGuide,
} from "../src/features/settings/connect-model.ts";
import type { ApiKey } from "../src/lib/types.ts";

const info: ConnectInfo = {
  launch: { command: "docker", args: ["exec", "-i", "d"] },
  hosts: ["box.example.com"],
  https: true,
  clientPackage: "/cli/diversify.tgz",
};
const states = (steps: readonly { id: string; state: string }[]) => steps.map((s) => `${s.id}:${s.state}`);

describe("the guide's address", () => {
  it("keeps only what differs from a new guide, beside what isn't the guide's", () => {
    expect(writeGuide("", NEW_GUIDE)).toBe("");
    const state = { ...NEW_GUIDE, client: "codex" as const, via: "ssh" as const, ssh: "me@box" };
    const search = writeGuide("?mock=live", state);
    expect(search).toBe("?mock=live&client=codex&via=ssh&ssh=me%40box");
    expect(readGuide(search)).toEqual(state);
    expect(writeGuide(search, NEW_GUIDE)).toBe("?mock=live");
  });

  it("reads nonsense as a new guide", () => {
    expect(readGuide("?where=moon&client=x&via=ftp&door=window&app=y")).toEqual(NEW_GUIDE);
  });
});

describe("the way to the engine", () => {
  it("offers https where there is an address and a command to install, else SSH", () => {
    expect(chooseVia(null, "https://box.example.com", info)).toBe("https");
    expect(chooseVia("ssh", "https://box.example.com", info)).toBe("ssh");
    expect(chooseVia(null, "https://box.example.com", { ...info, clientPackage: null })).toBe("ssh");
    expect(chooseVia("https", "https://box.example.com", { ...info, clientPackage: null })).toBe("https");
    expect(chooseVia("https", null, info)).toBe("ssh");
  });

  it("has no route while the sign-in is missing or isn't one", () => {
    const local = "http://127.0.0.1:8787";
    expect(guideRoute("computer", "ssh", "", local, info)).toBeNull();
    expect(guideRoute("computer", "ssh", "-oX=1", local, info)).toBeNull();
    expect(guideRoute("computer", "ssh", "me@box", local, info)).toEqual({ via: "ssh", destination: "me@box" });
    expect(guideRoute("computer", "https", "", "https://panel.example.com", info)).toEqual({ via: "https", url: "https://panel.example.com" });
    expect(guideRoute("here", "ssh", "", local, info)).toEqual({ via: "here" });
  });

  it("names only the troubles that way can have", () => {
    expect(troubles("ssh")).toContain("publickey");
    expect(troubles("https")).toEqual(["loopback", "expired", "silent"]);
    expect(troubles("here")).not.toContain("loopback");
  });
});

describe("progress", () => {
  const at = { install: true, add: true, asking: false, approved: false, connected: false };

  it("goes from asking to approving to trying", () => {
    expect(states(computerSteps(at))).toEqual(["install:current", "ask:current", "approve:todo", "add:todo", "try:todo"]);
    expect(states(computerSteps({ ...at, asking: true }))).toEqual(["install:done", "ask:current", "approve:current", "add:todo", "try:todo"]);
    expect(states(computerSteps({ ...at, approved: true }))).toEqual(["install:done", "ask:done", "approve:done", "add:current", "try:current"]);
    expect(computerSteps({ ...at, approved: true, connected: true }).every((s) => s.state === "done")).toBe(true);
  });

  it("leaves out the steps that don't apply", () => {
    expect(states(computerSteps({ ...at, install: false, add: false }))).toEqual(["ask:current", "approve:todo", "try:todo"]);
  });

  it("opens a way in first when an app has none", () => {
    expect(states(appSteps({ door: "open", approved: false, connected: false }))).toEqual(["code:current", "try:todo"]);
    expect(states(appSteps({ door: "closed", approved: false, connected: false }))).toEqual(["door:current", "code:todo", "try:todo"]);
    expect(states(appSteps({ door: "unseen", approved: false, connected: false }))).toEqual(["door:current", "code:current", "try:todo"]);
    expect(states(appSteps({ door: "closed", approved: true, connected: false }))).toEqual(["door:done", "code:done", "try:current"]);
  });

  it("picks the request of the pasted line, else the one that asks for a key", () => {
    const waiting = [
      { name: "owner@pc", grant: "session" },
      { name: "other@pc", grant: "key" },
      { name: "codex-laptop@pc", grant: "key" },
    ];
    expect(askingNow(waiting, "codex-laptop")?.name).toBe("codex-laptop@pc");
    expect(askingNow(waiting, "cursor")?.name).toBe("other@pc");
    expect(askingNow(waiting.slice(0, 1), "cursor")).toBeNull();
  });

  it("is connected only once the approved key's client has called since it asked", () => {
    const since = "2026-01-02T00:00:00.000Z";
    const key = (over: Partial<ApiKey>): ApiKey => ({
      id: "k",
      name: "codex@pc",
      scope: "read",
      createdAt: "2026-01-02T00:01:00.000Z",
      lastUsedAt: null,
      agentSeenAt: "2026-01-02T00:02:00.000Z",
      bounds: NO_KEY_BOUNDS,
      remote: false,
      ...over,
    });
    expect(connectedKey([key({})], "codex@pc", since)).not.toBeNull();
    expect(connectedKey([key({ agentSeenAt: null })], "codex@pc", since)).toBeNull();
    // A key of the same name from before proves nothing.
    expect(connectedKey([key({ createdAt: "2026-01-01T00:00:00.000Z" })], "codex@pc", since)).toBeNull();
    expect(connectedKey([key({ name: "cursor@pc" })], "codex@pc", since)).toBeNull();
  });
});
