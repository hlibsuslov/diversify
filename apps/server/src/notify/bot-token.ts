import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { open, seal } from "../vault/vault.ts";

/**
 * The bot token outside the vault, so a server that starts with a locked vault can still say so. It is sealed with a key of its own that
 * lies in a file beside the database: a copy of the database alone doesn't give the token away, whoever reads the whole data directory
 * can write as the bot (docs/THREAT_MODEL.md). Wallet keys never come here.
 */

export const BOT_KEY_FILE = "telegram.key";
const AAD = "telegram:bot-token:file";
const KEY_BYTES = 32;

const keyPath = (dataDir: string) => join(dataDir, BOT_KEY_FILE);

function readKey(dataDir: string): Buffer | null {
  try {
    const key = readFileSync(keyPath(dataDir));
    return key.length === KEY_BYTES ? key : null;
  } catch {
    return null;
  }
}

function makeKey(dataDir: string): Buffer {
  const path = keyPath(dataDir);
  const key = randomBytes(KEY_BYTES);
  // A new file, so its rights are ours whatever a leftover's were.
  rmSync(path, { force: true });
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, key);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return key;
}

/** Throws when the key file can't be written. */
export function sealBotToken(dataDir: string, token: string): string {
  const existing = readKey(dataDir);
  if (existing) chmodSync(keyPath(dataDir), 0o600);
  const key = existing ?? makeKey(dataDir);
  try {
    return seal(key, Buffer.from(token, "utf8"), AAD).toString("base64");
  } finally {
    key.fill(0);
  }
}

/** Throws when the key file is gone or is not the one the token was sealed with. */
export function openBotToken(dataDir: string, sealed: string): string {
  const key = readKey(dataDir);
  if (!key) throw new Error("The bot token's key file is missing");
  try {
    // One put back from a backup may be readable by others.
    chmodSync(keyPath(dataDir), 0o600);
  } catch {
    // Not ours to change (a read-only mount): it still opens the token.
  }
  try {
    return open(key, Buffer.from(sealed, "base64"), AAD).toString("utf8");
  } finally {
    key.fill(0);
  }
}

export const forgetBotKey = (dataDir: string): void => rmSync(keyPath(dataDir), { force: true });
