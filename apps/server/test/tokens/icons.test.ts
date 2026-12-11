import { describe, expect, it } from "vitest";
import { isPrivateIp, safeFetchImage } from "../../src/tokens/icons.ts";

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
