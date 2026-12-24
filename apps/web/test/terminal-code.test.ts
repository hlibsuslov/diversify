import { expect, it } from "vitest";
import { chosenBounds, sharedAsOwn } from "../src/features/settings/key-bounds-model.ts";
import { codeFromHash, pageFor } from "../src/features/settings/terminal-code.ts";

it("a link fills in the code for its own page only, and nothing else gets in through it", () => {
  expect(codeFromHash("#connect=bcdf-ghjk", "connect")).toBe("BCDF-GHJK");
  expect(codeFromHash("#terminal=BCDF-GHJK", "terminal")).toBe("BCDF-GHJK");
  expect(codeFromHash("#terminal=BCDF-GHJK", "connect")).toBeNull();
  for (const hash of ["", "#connect", "#connect=BCDFGHJK", "#connect=BCDF-GHJK&x=1", "#connect=<b>f-ghjk"]) expect(codeFromHash(hash, "connect")).toBeNull();
  expect(pageFor("key", " bcdf ghjk")).toBe("/settings/integrations#connect=BCDF-GHJK");
  expect(pageFor("session", "BCDF-GHJK")).toBe("/settings/account#terminal=BCDF-GHJK");
});

it("a key given by a code starts with the shared limits as its own, and with none that mean nothing for its access", () => {
  const draft = sharedAsOwn({ keyBuys: { dailyUsd: 500 }, keySends: { dailyUsd: 250 } });
  expect(chosenBounds(draft, "full")).toEqual({ change: { dailyBuyUsd: 500, dailySendUsd: 250 }, errors: {} });
  expect(chosenBounds(draft, "admin").change).toEqual({ dailyBuyUsd: 500 });
  expect(chosenBounds(draft, "read").change).toEqual({});
});
