import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.ts";

/** Where the `diversify` command for another computer is served from (ADR 0030); the panel's build puts it there (apps/web/pack-cli.ts). */
export const CLIENT_PACKAGE = "/cli/diversify.tgz";

export const panelDir = (config: Config): string => config.webDir ?? join(import.meta.dirname, "../../../web/dist");

/** The path to install it from, when this build has one and serves it. */
export function clientPackage(config: Config): string | null {
  const dir = panelDir(config);
  return existsSync(join(dir, "index.html")) && existsSync(join(dir, CLIENT_PACKAGE)) ? CLIENT_PACKAGE : null;
}
