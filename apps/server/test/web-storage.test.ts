import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { legacyStorageKey, readStored, type KeyValueStorage } from "@diversify/shared";
import { describe, expect, it } from "vitest";

/**
 * Browser settings saved before the rename (accrue-theme, accrue-privacy, accrue-locale, accrue-home-*, accrue.setup.*)
 * move to their diversify keys. The web app has no test runner of its own: its storage helper lives in @diversify/shared
 * and the inline boot script of apps/web/index.html is run here in a sandbox.
 */
function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
    removeItem: (k) => void data.delete(k),
  };
}

describe("readStored", () => {
  it("moves a value saved under the former key and deletes that key", () => {
    const storage = memoryStorage({ "accrue-home-layout": '{"v":1,"items":[]}', "accrue.setup.later": "1" });
    expect(readStored(storage, "diversify-home-layout")).toBe('{"v":1,"items":[]}');
    expect(readStored(storage, "diversify.setup.later")).toBe("1");
    expect(Object.fromEntries(storage.data)).toEqual({ "diversify-home-layout": '{"v":1,"items":[]}', "diversify.setup.later": "1" });
  });

  it("prefers the current key and leaves an older value alone", () => {
    const storage = memoryStorage({ "diversify-locale": "uk", "accrue-locale": "en" });
    expect(readStored(storage, "diversify-locale")).toBe("uk");
    expect(storage.data.get("accrue-locale")).toBe("en");
  });

  it("returns null when neither key holds anything", () => {
    expect(readStored(memoryStorage(), "diversify-theme")).toBeNull();
    expect(legacyStorageKey("diversify-theme")).toBe("accrue-theme");
  });
});

describe("index.html boot script", () => {
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;

  /** Runs the script the way the browser does before the first paint and returns the classes it put on <html>. */
  function boot(storage: ReturnType<typeof memoryStorage>, prefersDark = false): string[] {
    const classes = new Set<string>();
    const documentElement = { dataset: {}, classList: { toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)) } };
    runInNewContext(script, { localStorage: storage, document: { documentElement }, matchMedia: () => ({ matches: prefersDark }) });
    return [...classes].sort();
  }

  it("applies a theme and privacy mode saved before the rename and moves both to the new keys", () => {
    const storage = memoryStorage({ "accrue-theme": "dark", "accrue-privacy": "1" });
    expect(boot(storage)).toEqual(["dark", "privacy"]);
    expect(Object.fromEntries(storage.data)).toEqual({ "diversify-theme": "dark", "diversify-privacy": "1" });
    // Second load: same result from the new keys.
    expect(boot(storage)).toEqual(["dark", "privacy"]);
  });

  it("reads the new keys first and falls back to the system theme", () => {
    expect(boot(memoryStorage({ "diversify-theme": "light", "accrue-theme": "dark" }), true)).toEqual([]);
    expect(boot(memoryStorage(), true)).toEqual(["dark"]);
    expect(boot(memoryStorage({ "diversify-privacy": "0", "accrue-privacy": "1" }))).toEqual([]);
  });

  it("does not throw when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem() {},
      removeItem() {},
    };
    expect(() => boot(blocked as unknown as ReturnType<typeof memoryStorage>)).not.toThrow();
  });
});
