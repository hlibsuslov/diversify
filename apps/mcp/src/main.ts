#!/usr/bin/env node
import { configFiles } from "./cli/config-files.ts";
import { ConfigError } from "./client.ts";
import { parseMode, USAGE } from "./options.ts";
import { say, serveMcp } from "./serve.ts";

try {
  const mode = parseMode(process.argv.slice(2));
  // Here a key in the environment always was the whole answer: a profile some shell exports for the CLI changes nothing about it.
  const { DIVERSIFY_PROFILE, ...rest } = process.env;
  const keyed = process.env.DIVERSIFY_API_KEY ?? process.env.ACCRUE_API_KEY;
  if (mode.kind === "help") process.stdout.write(USAGE);
  else await serveMcp(mode, keyed ? rest : { ...rest, ...(DIVERSIFY_PROFILE !== undefined && { DIVERSIFY_PROFILE }) }, configFiles(process.env));
} catch (error) {
  say(error instanceof ConfigError ? error.message : String(error));
  process.exit(1);
}
