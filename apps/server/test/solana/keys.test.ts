import { ed25519 } from "@noble/curves/ed25519.js";
import { getBase58Decoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "../../src/chains/solana/cursor.ts";
import { addressFromSolanaSecret, generateSolanaKey, isValidSolanaAddress, parseSolanaSecret } from "../../src/chains/solana/keys.ts";

// RFC 8032 test vector 1.
const SEED_HEX = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const PUBLIC_HEX = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const ADDRESS = "FVen3X669xLzsi6N2V91DoiyzHzg1uAgqiT8jZ9nS96Z";
const secretBytes = () => Uint8Array.from(Buffer.from(SEED_HEX + PUBLIC_HEX, "hex"));
const base58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes);

describe("parseSolanaSecret", () => {
  it("reads a 64-byte secret as base58, as a JSON byte array and as hex", () => {
    const expected = secretBytes();
    expect(parseSolanaSecret(base58(expected))).toEqual(expected);
    expect(parseSolanaSecret(`  ${base58(expected)}\n`)).toEqual(expected);
    expect(parseSolanaSecret(JSON.stringify([...expected]))).toEqual(expected);
    expect(parseSolanaSecret(SEED_HEX + PUBLIC_HEX)).toEqual(expected);
    expect(parseSolanaSecret(`0x${SEED_HEX}${PUBLIC_HEX}`)).toEqual(expected);
  });

  it("refuses 32-byte values: they may be a public address rather than a seed", () => {
    const seed = secretBytes().slice(0, 32);
    expect(() => parseSolanaSecret(base58(seed))).toThrow(/32 bytes/);
    expect(() => parseSolanaSecret(JSON.stringify([...seed]))).toThrow(/32 bytes/);
    expect(() => parseSolanaSecret(ADDRESS)).toThrow(/32 bytes/);
  });

  it("refuses a key whose public half does not belong to the seed", () => {
    const bad = secretBytes();
    bad[40] = bad[40]! ^ 1;
    expect(() => parseSolanaSecret(base58(bad))).toThrow(/corrupt/);
  });

  it("rejects malformed input without echoing it", () => {
    for (const input of ["", "   ", "[1,2,", "[1,2,300]", "[1.5,2]", "0OIl-not-base58", "abc"]) {
      expect(() => parseSolanaSecret(input)).toThrow();
    }
    const secretLooking = "SECRET-DO-NOT-LEAK-0OIl";
    try {
      parseSolanaSecret(secretLooking);
    } catch (err) {
      expect(String(err)).not.toContain(secretLooking);
    }
    try {
      parseSolanaSecret("[1,2,SECRET-DO-NOT-LEAK");
    } catch (err) {
      expect(String(err)).not.toContain("SECRET-DO-NOT-LEAK");
    }
  });
});

describe("addressFromSolanaSecret", () => {
  it("derives the public address from the seed", () => {
    expect(addressFromSolanaSecret(secretBytes())).toBe(ADDRESS);
  });

  it("rejects wrong lengths and mismatched public halves", () => {
    expect(() => addressFromSolanaSecret(new Uint8Array(32))).toThrow(/64 bytes/);
    const bad = secretBytes();
    bad[63] = bad[63]! ^ 0xff;
    expect(() => addressFromSolanaSecret(bad)).toThrow(/corrupt/);
  });
});

describe("generateSolanaKey", () => {
  it("returns a fresh, self-consistent 64-byte key", () => {
    const a = generateSolanaKey();
    const b = generateSolanaKey();
    expect(a.secret).toHaveLength(64);
    expect(a.address).not.toBe(b.address);
    expect(addressFromSolanaSecret(a.secret)).toBe(a.address);
    expect(isValidSolanaAddress(a.address)).toBe(true);
    expect(parseSolanaSecret(base58(a.secret))).toEqual(a.secret);
    // The key really signs for the address it reports.
    const message = new TextEncoder().encode("diversify");
    const signature = ed25519.sign(message, a.secret.slice(0, 32));
    expect(ed25519.verify(signature, message, a.secret.slice(32))).toBe(true);
  });
});

describe("isValidSolanaAddress", () => {
  it("accepts base58 32-byte keys only", () => {
    expect(isValidSolanaAddress(ADDRESS)).toBe(true);
    expect(isValidSolanaAddress("11111111111111111111111111111111")).toBe(true);
    expect(isValidSolanaAddress("native")).toBe(false);
    expect(isValidSolanaAddress("0x" + PUBLIC_HEX)).toBe(false);
    expect(isValidSolanaAddress("")).toBe(false);
    expect(isValidSolanaAddress(ADDRESS + "1")).toBe(false);
    expect(isValidSolanaAddress(base58(secretBytes()))).toBe(false);
  });
});

describe("scan cursor", () => {
  it("round-trips and is stable regardless of insertion order", () => {
    const sigs = { zzz: "s3", aaa: "s1", mmm: "s2" };
    const text = encodeCursor({ height: 479_000_000n, sigs });
    expect(JSON.parse(text)).toEqual({ v: 1, height: "479000000", sigs });
    expect(Object.keys(JSON.parse(text).sigs)).toEqual(["aaa", "mmm", "zzz"]);
    expect(decodeCursor(text)).toEqual({ height: 479_000_000n, sigs });
    expect(encodeCursor(decodeCursor(text))).toBe(text);
    expect(encodeCursor({ height: 479_000_000n, sigs: { mmm: "s2", aaa: "s1", zzz: "s3" } })).toBe(text);
  });

  it("rejects cursors it did not write", () => {
    for (const bad of ["", "not json", "{}", '{"v":2,"height":"1","sigs":{}}', '{"v":1,"height":"-1","sigs":{}}', '{"v":1,"height":"1","sigs":{"a":1}}']) {
      expect(() => decodeCursor(bad)).toThrow(/cursor/);
    }
  });
});
