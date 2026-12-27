import { describe, expect, it } from "vitest";
import { answerTo, turned, wantedOf } from "../src/components/common/mascot-answers.ts";

const failed = (status: number, code = "x") => ({ ok: false, error: { status, code } }) as const;

describe("what the mascot does about what you did", () => {
  it("nods at what is on or saved, and shrugs at what is off", () => {
    expect([turned(true), turned(undefined), turned(false)]).toEqual(["nod", "nod", "shrug"]);
  });
  it("goes by what was sent, or is always the same", () => {
    expect(wantedOf((v: { on: boolean }) => turned(v.on), { on: false })).toBe("shrug");
    expect(wantedOf("shy", "a password")).toBe("shy");
    expect(wantedOf(undefined, {})).toBeNull();
  });
  it("is sad when it failed", () => {
    expect(answerTo("nod", { ok: true })).toBe("nod");
    expect(answerTo("nod", failed(503))).toBe("sad");
  });
  it("leaves alone what has no answer, also when it fails: real money", () => {
    expect(answerTo(null, { ok: true })).toBeNull();
    expect(answerTo(null, failed(503))).toBeNull();
  });
  it("leaves alone a refusal that is shown elsewhere", () => {
    for (const refusal of [failed(403, "wrong_password"), failed(401), failed(423)]) expect(answerTo("nod", refusal)).toBeNull();
  });
});
