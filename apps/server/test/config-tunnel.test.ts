import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

/** A tunnel's connector reaches the server on loopback, so the loopback-only guards do not protect it (docs/design/tunnels.md). */
describe("DIVERSIFY_TUNNEL", () => {
  const ready = { DIVERSIFY_TUNNEL: "true", DIVERSIFY_COOKIE_SECURE: "true", DIVERSIFY_ALLOWED_HOSTS: "box.example.ts.net" };

  it("is off by default", () => {
    expect(loadConfig({}).tunnel).toBe(false);
  });

  it("is accepted with wallet sign-in, secure cookies and the public host name allowed", () => {
    const c = loadConfig(ready);
    expect(c.tunnel).toBe(true);
    expect(c.allowedHosts).toContain("box.example.ts.net");
  });

  it("refuses the no-login mode: every visitor from the tunnel would arrive on loopback as the owner", () => {
    expect(() => loadConfig({ ...ready, DIVERSIFY_AUTH: "none" })).toThrow(/DIVERSIFY_TUNNEL=true needs DIVERSIFY_AUTH=wallet/);
  });

  it("refuses cookies without the Secure flag", () => {
    expect(() => loadConfig({ ...ready, DIVERSIFY_COOKIE_SECURE: "false" })).toThrow(/DIVERSIFY_TUNNEL=true needs DIVERSIFY_COOKIE_SECURE=true/);
  });

  it("refuses an empty host allowlist: the public name must be listed explicitly", () => {
    expect(() => loadConfig({ ...ready, DIVERSIFY_ALLOWED_HOSTS: " , " })).toThrow(
      /DIVERSIFY_TUNNEL=true needs the tunnel's host name in DIVERSIFY_ALLOWED_HOSTS/,
    );
    expect(() => loadConfig({ DIVERSIFY_TUNNEL: "true", DIVERSIFY_COOKIE_SECURE: "true" })).toThrow(/DIVERSIFY_ALLOWED_HOSTS/);
    expect(() => loadConfig({ ...ready, DIVERSIFY_ALLOWED_HOSTS: "localhost,127.0.0.1" })).toThrow(/DIVERSIFY_ALLOWED_HOSTS/);
  });

  it("does not count a loopback name in any spelling as the tunnel's name", () => {
    for (const hosts of ["[::1]", "LOCALHOST", "localhost:8787", "127.0.0.1:8787", "[::1]:8787", "::1", " Localhost "]) {
      expect(() => loadConfig({ ...ready, DIVERSIFY_ALLOWED_HOSTS: hosts }), hosts).toThrow(/DIVERSIFY_ALLOWED_HOSTS/);
    }
    expect(loadConfig({ ...ready, DIVERSIFY_ALLOWED_HOSTS: "localhost,Box.Example.ts.net:443" }).tunnel).toBe(true);
  });

  it("names every missing setting at once", () => {
    expect(() => loadConfig({ DIVERSIFY_TUNNEL: "yes", DIVERSIFY_AUTH: "none" })).toThrow(
      /DIVERSIFY_AUTH=wallet.*DIVERSIFY_COOKIE_SECURE=true.*DIVERSIFY_ALLOWED_HOSTS/,
    );
  });

  it("rejects values that are not a boolean", () => {
    expect(() => loadConfig({ DIVERSIFY_TUNNEL: "cloudflare" })).toThrow();
  });
});
