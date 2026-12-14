import { describe, expect, it } from "vitest";
import { tickerInitials } from "@diversify/shared";
import { generatedIconSvg } from "../../src/tokens/icon-svg.ts";
import { isPrivateIp, safeFetchImage, sniffImageType } from "../../src/tokens/safe-fetch.ts";

describe("isPrivateIp", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
  ])("blocks IPv4 %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(["1.1.1.1", "8.8.8.8", "93.184.216.34", "172.32.0.1", "100.63.255.255", "198.20.0.1"])("allows public IPv4 %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });

  it.each([
    "::",
    "::1",
    "[::1]",
    "0:0:0:0:0:0:0:1",
    "fe80::1",
    "fe80::1%eth0",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "fec0::1",
    "2001:db8::1",
    "2001::1",
    "::127.0.0.1",
    "100::1",
  ])("blocks IPv6 %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each([
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::FFFF:7F00:0001",
    "0:0:0:0:0:ffff:7f00:1",
    "::ffff:10.0.0.1",
    "::ffff:a9fe:a9fe",
    "::ffff:c0a8:1",
    "::ffff:0:127.0.0.1",
    "::ffff:0.0.0.0",
  ])("unwraps IPv4-mapped %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(["64:ff9b::7f00:1", "64:ff9b::127.0.0.1", "64:ff9b::a9fe:a9fe", "64:ff9b::a00:1", "64:ff9b:1::1"])("unwraps NAT64 %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it("unwraps 6to4 relays to private IPv4", () => {
    expect(isPrivateIp("2002:7f00:1::")).toBe(true);
    expect(isPrivateIp("2002:a9fe:a9fe::1")).toBe(true);
  });

  it.each(["2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8", "::ffff:808:808", "64:ff9b::808:808", "2002:808:808::1"])(
    "allows public IPv6 %s",
    (ip) => {
      expect(isPrivateIp(ip)).toBe(false);
    },
  );

  it("treats anything that is not an IP literal as non-public", () => {
    expect(isPrivateIp("localhost")).toBe(true);
    expect(isPrivateIp("")).toBe(true);
    expect(isPrivateIp("1:2:3")).toBe(true);
  });
});

describe("safeFetchImage", () => {
  // These must be refused before any socket opens: Node connects to an IP literal without consulting the DNS guard.
  it.each([
    "https://[::1]/logo.png",
    "https://[::ffff:7f00:1]/logo.png",
    "https://[::ffff:127.0.0.1]/logo.png",
    "https://[64:ff9b::7f00:1]/logo.png",
    "https://[fe80::1]/logo.png",
    "https://[fd00::1]/logo.png",
    "https://[2002:7f00:1::]/logo.png",
    "https://127.0.0.1/logo.png",
    "https://127.1/logo.png",
    "https://2130706433/logo.png",
    "https://0x7f.0.0.1/logo.png",
    "https://169.254.169.254/latest/meta-data/",
    "https://10.0.0.5:8443/logo.png",
  ])("refuses the literal host in %s", async (url) => {
    expect(await safeFetchImage(url)).toBeNull();
  });

  it("refuses plain http and embedded credentials", async () => {
    expect(await safeFetchImage("http://example.com/logo.png")).toBeNull();
    expect(await safeFetchImage("https://user:pass@example.com/logo.png")).toBeNull();
  });

  it("refuses a name that resolves to a loopback address", async () => {
    await expect(safeFetchImage("https://localhost/logo.png")).rejects.toThrow(/non-public/);
  });
});

describe("sniffImageType", () => {
  const hex = (h: string) => Buffer.from(h, "hex");
  const ascii = (text: string) => Buffer.from(text, "latin1");

  it.each([
    ["PNG", hex("89504e470d0a1a0a0000000d49484452"), "image/png"],
    ["JPEG", hex("ffd8ffe000104a464946"), "image/jpeg"],
    ["GIF87a", ascii("GIF87a\x01\x00\x01\x00"), "image/gif"],
    ["GIF89a", ascii("GIF89a\x01\x00\x01\x00"), "image/gif"],
    ["WebP", Buffer.concat([ascii("RIFF"), hex("24000000"), ascii("WEBPVP8 ")]), "image/webp"],
  ])("recognises %s by its first bytes", (_name, bytes, type) => {
    expect(sniffImageType(bytes)).toBe(type);
  });

  it.each([
    ["an SVG", ascii('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ["an XML-prologued SVG", ascii('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["HTML", ascii("<!doctype html><script>alert(1)</script>")],
    ["a WAV file (RIFF, not WEBP)", Buffer.concat([ascii("RIFF"), hex("24000000"), ascii("WAVEfmt ")])],
    ["a truncated PNG signature", hex("89504e470d0a1a")],
    ["a BMP", ascii("BM......")],
    ["nothing", Buffer.alloc(0)],
  ])("refuses %s", (_name, bytes) => {
    expect(sniffImageType(bytes)).toBeNull();
  });

  it("reads a view into a larger buffer from the view's own start", () => {
    const pool = Buffer.concat([ascii("xxxx"), hex("ffd8ffe0")]);
    expect(sniffImageType(pool.subarray(4))).toBe("image/jpeg");
    expect(sniffImageType(pool)).toBeNull();
  });
});

describe("the drawn fallback icon", () => {
  it.each([
    ["USDC", "US"],
    ["TSLAx", "TS"],
    ["bMSFT", "BM"],
    ["ABI.BEx", "AB"],
    ["a", "A"],
    ["", "?"],
    ["$$$", "?"],
    ["\u0442\u0435\u0441\u0442", "?"],
    ["<script>", "SC"],
  ])("spells %j as %j", (ticker, initials) => {
    expect(tickerInitials(ticker)).toBe(initials);
  });

  it("is one fixed template with the initials as its only variable part", () => {
    const svg = generatedIconSvg("pepe").toString("utf8");
    expect(svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48">' +
        '<circle cx="24" cy="24" r="24" fill="#71717a"/>' +
        '<text x="24" y="30" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="17" font-weight="600" fill="#fafafa">PE</text>' +
        "</svg>",
    );
  });

  it.each(['"><script>alert(1)</script>', "</text><script>x</script>", "&amp;&lt;", "\u202e\u0000", "' onload='x"])(
    "carries nothing of a hostile symbol (%j) into the markup",
    (symbol) => {
      const svg = generatedIconSvg(symbol).toString("utf8");
      expect(svg).not.toMatch(/<script|onload|javascript:|<foreignObject|href=/i);
      expect(svg.match(/</g)).toHaveLength(5); // <svg>, <circle/>, <text>, </text>, </svg>: nothing extra
    },
  );
});
