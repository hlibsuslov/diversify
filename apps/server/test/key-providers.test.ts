import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db/store.ts";
import { openDb } from "../src/db/db.ts";
import { KEY_PROVIDERS, type KeyProbe, keyProvider } from "../src/engine/key-providers.ts";
import { applyProviderSettings, providerSettings, saveProviderSettings } from "../src/engine/providers.ts";

const store = () => new Store(openDb(":memory:"));

describe("the table of service keys", () => {
  it("names each key once: its id, its field and its variable", () => {
    for (const column of ["id", "field", "env"] as const) expect(new Set(KEY_PROVIDERS.map((k) => k[column])).size, column).toBe(KEY_PROVIDERS.length);
    for (const k of KEY_PROVIDERS) expect(k.env, k.id).toMatch(/^DIVERSIFY_[A-Z]+_API_KEY$/);
    expect(keyProvider("relay")?.field).toBe("relayApiKey");
    expect(keyProvider("bing")).toBeUndefined();
  });

  it.each(KEY_PROVIDERS.map((k) => [k.id, k] as const))(
    "%s: the variable fills its field and wins over the panel, and the panel fills what the environment left",
    (_id, k) => {
      const s = store();
      saveProviderSettings(s, { [k.field]: "panel-value-1234" });
      expect(providerSettings(s)[k.field]).toBe("panel-value-1234");

      const bare = loadConfig({});
      expect(bare.fromEnv[k.field]).toBe(false);
      expect(bare[k.field]).toBeUndefined();
      expect(applyProviderSettings(bare, s)[k.field]).toBe("panel-value-1234");

      const env = loadConfig({ [k.env]: "env-value-5678" });
      expect(env.fromEnv[k.field]).toBe(true);
      expect(env[k.field]).toBe("env-value-5678");
      expect(applyProviderSettings(env, s)[k.field]).toBe("env-value-5678");

      saveProviderSettings(s, { [k.field]: null });
      expect(providerSettings(s)[k.field]).toBeUndefined();
    },
  );

  it("saves only what the change names, trims a value, and ignores an empty one", () => {
    const s = store();
    saveProviderSettings(s, { relayApiKey: "  relay-1234  ", jupiterApiKey: "jup-1234" });
    saveProviderSettings(s, { pythApiKey: "pyth-1234", jupiterApiKey: "   " });
    expect(providerSettings(s)).toEqual({ relayApiKey: "relay-1234", jupiterApiKey: "jup-1234", pythApiKey: "pyth-1234" });
    saveProviderSettings(s, { relayApiKey: null });
    expect(providerSettings(s)).toEqual({ jupiterApiKey: "jup-1234", pythApiKey: "pyth-1234" });
  });

  it("builds the request that checks each key, with the key only in a header", () => {
    for (const k of KEY_PROVIDERS) {
      const probe: KeyProbe = k.probe("key-value-0123456789", { pythUrl: undefined });
      expect(probe.url, k.id).toMatch(/^https:\/\//);
      expect(probe.url + String(probe.init.body ?? ""), k.id).not.toContain("key-value-0123456789");
      expect(JSON.stringify(probe.init.headers), k.id).toContain("key-value-0123456789");
    }
  });
});
