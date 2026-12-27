import { describe, expect, it } from "vitest";
import { signInMood } from "../src/features/auth/auth-mood.ts";
import { browserName } from "../src/features/auth/browser-name.ts";
import { looksLikeSetupCode, setupCodeFromHash } from "../src/features/auth/setup-code.ts";
import { isPhone, walletAppLinks } from "../src/features/auth/wallet-app-links.ts";

describe("setup code", () => {
  it("is recognised however it is typed, and nothing else is", () => {
    for (const code of ["1A2B-3C4D-5E6F", "1a2b3c4d5e6f", " 1a2b 3c4d 5e6f "]) expect(looksLikeSetupCode(code), code).toBe(true);
    for (const code of ["", "1A2B", "1A2B-3C4D-5E6G", "1A2B-3C4D-5E6F-7A8B"]) expect(looksLikeSetupCode(code), code).toBe(false);
  });

  it("is read from the server's link and from no other hash", () => {
    expect(setupCodeFromHash("#setup=1a2b-3c4d-5e6f")).toBe("1A2B-3C4D-5E6F");
    for (const hash of ["", "#setup=", "#setup=<b>x</b>", "#other=1A2B-3C4D-5E6F", "#setup=1A2B-3C4D-5E6F&x=1"])
      expect(setupCodeFromHash(hash), hash).toBeNull();
  });
});

describe("wallet app links", () => {
  const at = (url: string) => new URL(url);
  it("open the same page, without its query and hash", () => {
    expect(walletAppLinks(at("https://box.example:8443/activity?x=1#setup=1A2B-3C4D-5E6F"))).toEqual({
      metamask: "https://link.metamask.io/dapp/box.example:8443/activity",
      phantom: "https://phantom.com/ul/browse/https%3A%2F%2Fbox.example%3A8443%2Factivity?ref=https%3A%2F%2Fbox.example%3A8443",
    });
  });
  it("are not offered on a plain-http panel", () => expect(walletAppLinks(at("http://192.168.1.5:8787/"))).toBeNull());
  it("are for phones and tablets, an iPad that calls itself a Mac included", () => {
    expect(isPhone({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7)", maxTouchPoints: 5 })).toBe(true);
    expect(isPhone({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 })).toBe(true);
    expect(isPhone({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 })).toBe(false);
    expect(isPhone({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 10 })).toBe(false);
  });
});

describe("browser name", () => {
  it.each([
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", "Chrome", "Windows", false],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0", "Edge", "Windows", false],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1", "Safari", "iOS", true],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36", "Chrome", "Android", true],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0", "Firefox", "Linux", false],
    ["curl/8.1", null, null, false],
    [null, null, null, false],
  ])("%s", (ua, browser, system, phone) => expect(browserName(ua)).toEqual({ browser, system, phone }));
});

describe("the mascot before the app opens", () => {
  it("waits with the owner for the wallet, and is at rest after any answer that opens nothing", () => {
    expect(signInMood("hello", false, undefined)).toBe("hello");
    expect(signInMood("hello", true, "generic")).toBe("wait");
    expect(signInMood("hello", false, "pending")).toBe("wait");
    expect(signInMood("hello", false, "rejected")).toBe("rest");
    expect(signInMood("hello", false, "notOwner")).toBe("rest");
    expect(signInMood("hello", false, "generic")).toBe("rest");
  });
});
