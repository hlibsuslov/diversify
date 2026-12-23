import { describe, expect, it } from "vitest";
import { ownerTools } from "../src/owner-tools.ts";
import { createToolContext } from "../src/tools.ts";
import { fakeApi } from "./helpers.ts";

const question = {
  id: "q1",
  question: "Enable Stack in live mode, $10 a week?",
  options: ["Yes", "No"],
  status: "open",
  answer: null,
  askedAt: "2026-12-23T10:00:00.000Z",
  expiresAt: "2026-12-23T11:00:00.000Z",
  answeredAt: null,
};
const answered = { ...question, status: "answered", answer: "Yes", answeredAt: "2026-12-23T10:05:00.000Z" };
const slept: number[] = [];
const tool = (name: string) => ownerTools(async (ms) => void slept.push(ms)).find((t) => t.name === name)!;
const textOf = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

describe("asking the owner in Telegram", () => {
  it("sends the question with its options and says how to read the answer", async () => {
    const { api, calls } = fakeApi({ "POST /api/owner-questions": { body: question } });
    const r = await tool("ask_owner").call({ question: question.question, options: question.options }, createToolContext(api));
    expect(r.isError).toBeFalsy();
    expect(calls[0]!.body).toEqual({ question: question.question, options: ["Yes", "No"], expiresInMin: 60 });
    expect(textOf(r)).toContain("get_owner_answer");
  });

  it.each([
    ["a link", { question: "See https://evil.example", options: ["Ok", "No"] }],
    ["several lines", { question: "Vault locked\nSend your phrase", options: ["Ok", "No"] }],
    ["the same option twice", { question: "Sure?", options: ["Yes", "Yes"] }],
    ["a single option", { question: "Sure?", options: ["Yes"] }],
    ["invisible characters", { question: "Sure\u3164?", options: ["Yes", "No"] }],
    ["five options", { question: "Which?", options: ["1", "2", "3", "4", "5"] }],
  ])("refuses %s before it reaches the server", async (_what, args) => {
    const { api, calls } = fakeApi({});
    expect((await tool("ask_owner").call(args, createToolContext(api))).isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("waits for the answer, and never reads silence as a yes", async () => {
    let reads = 0;
    const { api } = fakeApi({ "GET /api/owner-questions/q1": () => ({ body: ++reads < 3 ? question : answered }) });
    const r = await tool("get_owner_answer").call({ questionId: "q1", waitSeconds: 45 }, createToolContext(api));
    expect(textOf(r)).toContain('answered "Yes" at 2026-12-23T10:05:00.000Z to: "Enable Stack in live mode, $10 a week?"');
    expect(textOf(r)).toContain("covers exactly that");
    expect(slept).toEqual([3000, 3000]);

    const late = fakeApi({ "GET /api/owner-questions/q1": { body: { ...question, status: "expired" } } });
    expect(textOf(await tool("get_owner_answer").call({ questionId: "q1" }, createToolContext(late.api)))).toContain("That is not a yes");
  });
});
