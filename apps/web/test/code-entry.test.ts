/** A code is read however it reaches the panel: typed on any layout, pasted alone, in its line or in its link. */
import { expect, it } from "vitest";
import { codeLength, DEVICE_CODE, formatCode, isRefused, pastedCode, SETUP_CODE, typedCode } from "../src/lib/code-entry.ts";

it("typing takes what the code can hold and drops the rest", () => {
  expect(typedCode("bcdf-ghjk", DEVICE_CODE)).toBe("BCDFGHJK");
  expect(typedCode("a1b", DEVICE_CODE)).toBe("B");
  expect(typedCode("1a2b 3g", SETUP_CODE)).toBe("1A2B3");
  expect(isRefused("a", DEVICE_CODE)).toBe(true);
  expect(isRefused("bc - df", DEVICE_CODE)).toBe(false);
});

it("typing works on the Ukrainian and Russian layouts: the key counts, not the letter on it", () => {
  // The keys B C D F, then G H J K.
  expect(typedCode("исвапрол", DEVICE_CODE)).toBe("BCDFGHJK");
  expect(typedCode("фисвуа", SETUP_CODE)).toBe("ABCDEF");
  expect(typedCode("ыі", DEVICE_CODE)).toBe("SS");
});

it("a letter a hex code can't have is read as the digit it looks like", () => {
  expect(typedCode("OIl", SETUP_CODE)).toBe("011");
  expect(pastedCode("1A2B-3C4D-5E6O", SETUP_CODE)).toBe("1A2B3C4D5E60");
});

it("a paste finds the code in its line or link, whole or in part, and nothing in other text", () => {
  for (const text of [
    "BCDF-GHJK",
    " bcdf ghjk\n",
    "bcdfghjk",
    "Enter the code BCDF-GHJK in the panel",
    "http://box:8787/settings/integrations#connect=BCDF-GHJK",
  ])
    expect(pastedCode(text, DEVICE_CODE), text).toBe("BCDFGHJK");
  for (const text of ["First sign-in setup code: 1A2B-3C4D-5E6F  (makes the signing wallet the owner)", "code 1a2b-3c4d-5e6f", "1A2B 3C4D 5E6F"])
    expect(pastedCode(text, SETUP_CODE), text).toBe("1A2B3C4D5E6F");
  expect(pastedCode("BCDF-", DEVICE_CODE)).toBe("BCDF");
  for (const text of ["", "  ", "hello world", "BCDF-GHJK-LMNP", "correct horse battery"]) expect(pastedCode(text, DEVICE_CODE), text).toBeNull();
});

it("is shown the way it is printed", () => {
  expect(formatCode("BCDFGHJK", DEVICE_CODE)).toBe("BCDF-GHJK");
  expect(formatCode("1A2B3", SETUP_CODE)).toBe("1A2B-3");
  expect(formatCode("", SETUP_CODE)).toBe("");
  expect(codeLength(SETUP_CODE)).toBe(12);
});
