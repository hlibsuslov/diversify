import { describe, expect, it } from "vitest";
import { errorResult } from "../src/toolkit.ts";

describe("errorResult", () => {
  it("redacts the API's message before it reaches the agent, in the text and in the data", () => {
    const res = errorResult('Jupiter quote failed: https://api.jup.ag/swap?api-key=SECRETQ {"x-api-key":"SECRETH"}', {
      code: "no_quote",
      kind: "rejected",
    });
    expect(JSON.stringify(res)).not.toMatch(/SECRET/);
  });
});
