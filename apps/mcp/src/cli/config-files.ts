import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ConfigError } from "../client.ts";
import type { ConfigFiles } from "./credentials.ts";

const WINDOWS = process.platform === "win32";

export function configDir(env: Record<string, string | undefined>): string {
  if (env.DIVERSIFY_CONFIG_DIR) return env.DIVERSIFY_CONFIG_DIR;
  if (WINDOWS && env.APPDATA) return join(env.APPDATA, "diversify");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "diversify");
}

export function configFiles(env: Record<string, string | undefined>): ConfigFiles {
  const dir = configDir(env);
  return {
    read(name) {
      const path = join(dir, name);
      let mode: number;
      try {
        mode = statSync(path).mode;
      } catch {
        return null;
      }
      // Like ssh with a private key: a file others can read is not a secret any more.
      if (!WINDOWS && (mode & 0o077) !== 0) throw new ConfigError(`${path} can be read by others on this computer. Run: chmod 600 ${path}`);
      return readFileSync(path, "utf8");
    },
    write(name, text) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, name);
      // Written beside and renamed: never half a file, and never readable by others in between.
      const draft = `${path}.${process.pid}.tmp`;
      writeFileSync(draft, text, { mode: 0o600 });
      if (!WINDOWS) chmodSync(draft, 0o600);
      renameSync(draft, path);
    },
  };
}
