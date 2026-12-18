import { ed25519 } from "@noble/curves/ed25519.js";
import { getAddressDecoder } from "@solana/kit";
import { privateKeyToAddress } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  derivationPath,
  deriveEvmKey,
  deriveSolanaKey,
  generateMnemonic,
  indexFromPath,
  mnemonicToSeed,
  normalizeMnemonic,
  slip10Ed25519,
  validateMnemonic,
} from "../../src/vault/hd.ts";
import { ABANDON } from "./helpers.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const fromHex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
const solanaAddress = (secret: Uint8Array) => getAddressDecoder().decode(secret.slice(32));

describe("SLIP-0010 ed25519", () => {
  // https://github.com/satoshilabs/slips/blob/master/slip-0010.md#test-vector-1-for-ed25519
  const seed = fromHex("000102030405060708090a0b0c0d0e0f");

  it("derives the master node (chain m)", () => {
    const m = slip10Ed25519(seed, []);
    expect(hex(m.chainCode)).toBe("90046a93de5380a72b5e45010748567d5ea02bbf6522f979e05c0d8d8ca9fffb");
    expect(hex(m.key)).toBe("2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7");
    expect(`00${hex(ed25519.getPublicKey(m.key))}`).toBe("00a4b2856bfec510abab89753fac1ac0e1112364e7d250545963f135f2a33188ed");
  });

  it("derives the hardened child m/0'", () => {
    const n = slip10Ed25519(seed, [0x8000_0000]);
    expect(hex(n.chainCode)).toBe("8b59aa11380b624e81507a27fedda59fea6d0b779a778918a2fd3590e16e9c69");
    expect(hex(n.key)).toBe("68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3");
    expect(`00${hex(ed25519.getPublicKey(n.key))}`).toBe("008c8a13df77a28f3445213a0f432fde644acaa215fc72dcdf300d5efaa85d350c");
  });

  it("refuses non-hardened indexes, which ed25519 cannot derive", () => {
    expect(() => slip10Ed25519(seed, [0])).toThrow(/hardened/);
  });
});

describe("recovery phrase vectors", () => {
  // Phrase, paths and keys: https://github.com/hdwallet-io/python-hdwallet README ("Mnemonic: abandon ... about").
  // The Solana public keys of indexes 0-2 also appear in KeystoneHQ/keystone3-firmware rust/apps/solana/src/address.rs.
  const seed = mnemonicToSeed(ABANDON);

  it("BIP-39 seed of the abandon phrase", () => {
    expect(hex(seed)).toBe("5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4");
  });

  it.each([
    [0, "1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727", "0x9858EfFD232B4033E47d90003D41EC34EcaEda94"],
    [1, "9a983cb3d832fbde5ab49d692b7a8bf5b5d232479c99333d0fc8e1d21f1b55b6", "0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0"],
  ])("EVM m/44'/60'/0'/0/%i", (index, privateKey, address) => {
    const key = deriveEvmKey(seed, index);
    expect(key).toHaveLength(32);
    expect(hex(key)).toBe(privateKey);
    expect(privateKeyToAddress(`0x${hex(key)}`)).toBe(address);
  });

  it.each([
    [0, "37df573b3ac4ad5b522e064e25b63ea16bcbe79d449e81a0268d1047948bb445", "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk"],
    [1, null, "Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb"],
    [2, null, "7WktogJEd2wQ9eH2oWusmcoFTgeYi6rS632UviTBJ2jm"],
  ])("Solana m/44'/501'/%i'/0'", (index, privateSeed, address) => {
    const secret = deriveSolanaKey(seed, index);
    expect(secret).toHaveLength(64);
    if (privateSeed) expect(hex(secret.slice(0, 32))).toBe(privateSeed);
    expect(hex(secret.slice(32))).toBe(hex(ed25519.getPublicKey(secret.slice(0, 32))));
    expect(solanaAddress(secret)).toBe(address);
  });

  it("keeps different accounts apart and is deterministic", () => {
    expect(hex(deriveEvmKey(seed, 5))).toBe(hex(deriveEvmKey(seed, 5)));
    expect(hex(deriveEvmKey(seed, 5))).not.toBe(hex(deriveEvmKey(seed, 6)));
    expect(hex(deriveSolanaKey(seed, 5))).not.toBe(hex(deriveSolanaKey(seed, 6)));
  });

  it("does not touch the seed it was given", () => {
    const copy = Uint8Array.from(seed);
    deriveEvmKey(seed, 0);
    deriveSolanaKey(seed, 0);
    expect(hex(seed)).toBe(hex(copy));
  });

  it("rejects account indexes outside the BIP-32 range", () => {
    for (const bad of [-1, 1.5, 2 ** 31, Number.NaN]) {
      expect(() => deriveEvmKey(seed, bad)).toThrow(RangeError);
      expect(() => deriveSolanaKey(seed, bad)).toThrow(RangeError);
    }
  });
});

describe("mnemonics", () => {
  it("generates valid phrases of 12 and 24 words", () => {
    const twelve = generateMnemonic(12);
    const twentyFour = generateMnemonic(24);
    expect(twelve.split(" ")).toHaveLength(12);
    expect(twentyFour.split(" ")).toHaveLength(24);
    expect(validateMnemonic(twelve)).toBe(true);
    expect(validateMnemonic(twentyFour)).toBe(true);
    expect(generateMnemonic(24)).not.toBe(twentyFour);
  });

  it("checks the wordlist and the checksum", () => {
    expect(validateMnemonic(ABANDON)).toBe(true);
    expect(validateMnemonic(ABANDON.replace(/about$/, "abandon"))).toBe(false); // valid words, bad checksum
    expect(validateMnemonic(ABANDON.replace(/about$/, "zzzzz"))).toBe(false); // not a BIP-39 word
    expect(validateMnemonic("abandon abandon abandon")).toBe(false);
    expect(validateMnemonic("")).toBe(false);
  });

  it("accepts pasted phrases with odd spacing and case", () => {
    const messy = `  ${ABANDON.toUpperCase().replaceAll(" ", "   ")}\n`;
    expect(validateMnemonic(messy)).toBe(true);
    expect(normalizeMnemonic(messy)).toBe(ABANDON);
    expect(hex(mnemonicToSeed(messy))).toBe(hex(mnemonicToSeed(ABANDON)));
  });
});

describe("derivation paths", () => {
  it("uses the MetaMask path for EVM and mock, the Phantom path for Solana", () => {
    expect(derivationPath("evm", 3)).toBe("m/44'/60'/0'/0/3");
    expect(derivationPath("mock", 3)).toBe("m/44'/60'/0'/0/3");
    expect(derivationPath("solana", 3)).toBe("m/44'/501'/3'/0'");
  });

  it("reads the index back and refuses paths it did not produce", () => {
    expect(indexFromPath("m/44'/60'/0'/0/12")).toBe(12);
    expect(indexFromPath("m/44'/501'/7'/0'")).toBe(7);
    expect(indexFromPath("m/44'/60'/1'/0/0")).toBeNull();
    expect(indexFromPath("m/44'/501'/0'")).toBeNull();
    expect(indexFromPath("m/44'/60'/0'/0/99999999999")).toBeNull();
  });
});

describe("one account on every EVM chain (the wallets of a strategy's lanes)", () => {
  it("is one key, so Ethereum and BNB Smart Chain have the same address and the same path, and Solana has its own", () => {
    const seed = mnemonicToSeed(ABANDON);
    const evm = privateKeyToAddress(`0x${hex(deriveEvmKey(seed, 1))}`);
    // The chain is not part of an EVM derivation: both chains are the same account.
    expect(derivationPath("evm", 1)).toBe("m/44'/60'/0'/0/1");
    expect(privateKeyToAddress(`0x${hex(deriveEvmKey(seed, 1))}`)).toBe(evm);
    expect(solanaAddress(deriveSolanaKey(seed, 1))).not.toBe(evm);
    expect(derivationPath("solana", 1)).not.toBe(derivationPath("evm", 1));
  });
});
