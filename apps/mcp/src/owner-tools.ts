import { z } from "zod";
import { OwnerQuestion, OwnerQuestionCreate } from "@diversify/shared";
import { ADDS, defineTool, READ_ONLY, type Tool } from "./toolkit.ts";

/** How often a waiting get_owner_answer looks again. */
const LOOK_EVERY_MS = 3_000;

const status = (q: OwnerQuestion) =>
  q.status === "answered"
    ? `The owner answered "${q.answer}" at ${q.answeredAt} to: "${q.question}" It covers exactly that, once, and nothing else.`
    : q.status === "expired"
      ? "The owner did not answer in time. That is not a yes: do nothing that needs one."
      : `No answer yet; the question is open until ${q.expiresAt}.`;

/** Questions to the owner in their Telegram chat, for when they are not in the conversation. */
export function ownerTools(sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Tool[] {
  return [
    defineTool({
      name: "ask_owner",
      title: "Ask the owner in Telegram",
      description:
        "Send the owner one question with 2 to 4 answer buttons through their diversify Telegram bot, for when they are not in this conversation. They see that an agent wrote it and which key. Say the whole plan in the question (what, how much, paper or live): their answer covers exactly that and unlocks nothing on the server, whose limits stay as they are. Plain text on one line, no links. At most 3 open questions and 20 a day. Requires an API key with the control scope and a connected bot. Then read the answer with get_owner_answer.",
      inputSchema: {
        question: OwnerQuestionCreate.shape.question.describe("The question, up to 500 characters."),
        options: OwnerQuestionCreate.shape.options.describe('The answers to choose from, up to 40 characters each, for example ["Yes, enable it", "No"].'),
        expiresInMin: OwnerQuestionCreate.shape.expiresInMin.describe("Minutes the question stays open (5 to 1440, default 60)."),
      },
      annotations: ADDS,
      scope: "control",
      async run(input, { api }) {
        const q = await api.post("/api/owner-questions", input, OwnerQuestion);
        return {
          text: `Asked the owner in Telegram [question ${q.id}], open until ${q.expiresAt}. Read the answer with get_owner_answer.`,
          data: { question: q },
        };
      },
    }),

    defineTool({
      name: "get_owner_answer",
      title: "Read the owner's answer",
      description:
        "The answer to a question this key asked with ask_owner: open, answered (with the option the owner pressed) or expired. waitSeconds waits for it instead of asking again and again. No answer is not a yes.",
      inputSchema: {
        questionId: z.string().min(1).max(40).describe("The id ask_owner returned."),
        waitSeconds: z.number().int().min(0).max(45).default(0).describe("Wait up to this long for the answer (0 to 45, default 0)."),
      },
      annotations: READ_ONLY,
      async run({ questionId, waitSeconds }, { api }) {
        const read = () => api.get(`/api/owner-questions/${encodeURIComponent(questionId)}`, OwnerQuestion);
        let q = await read();
        for (let waited = 0; q.status === "open" && waited < waitSeconds * 1000; waited += LOOK_EVERY_MS) {
          await sleep(LOOK_EVERY_MS);
          q = await read();
        }
        return { text: status(q), data: { question: q } };
      },
    }),
  ];
}
