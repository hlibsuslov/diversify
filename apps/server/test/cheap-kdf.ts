import { vi } from "vitest";

/**
 * The master password's scrypt (N = 2^17, a quarter of a second a run) at a cost that does not show, for files that open a vault in
 * every test and are not about the vault. Imported first: the vault takes `scrypt` when it loads.
 */
vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  const scrypt = (password: string, salt: Buffer, length: number, options: object, done: (err: Error | null, key: Buffer) => void) =>
    real.scrypt(password, salt, length, { ...options, N: 2 ** 10 }, done);
  return { ...real, default: { ...real, scrypt }, scrypt };
});
