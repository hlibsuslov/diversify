#!/usr/bin/env node
// `diversify`: the same tools as the MCP server, as shell commands (docs/design/cli.md).
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { text } from "node:stream/consumers";
import { EXIT } from "./cli/exit.ts";
import { runCli } from "./cli/run.ts";

// `diversify ... | head -1` closes the pipe early: that is the reader's choice, not a failure.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
  process.exit(process.exitCode ?? EXIT.ok);
});
// Nobody reads the warnings any more: the command itself, an emergency stop above all, still goes on.
process.stderr.on("error", () => {});
process.on("SIGINT", () => process.exit(EXIT.interrupted));

process.exitCode = await runCli(process.argv.slice(2), {
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  outIsTerminal: process.stdout.isTTY === true,
  canAsk: process.stdin.isTTY === true && process.stderr.isTTY === true,
  readFile: (path) => readFileSync(path, "utf8"),
  readStdin: () => text(process.stdin),
  // Closing the input (Ctrl+D) is not a yes.
  ask: async (question) => {
    const lines = createInterface({ input: process.stdin, output: process.stderr });
    lines.on("SIGINT", () => process.exit(EXIT.interrupted));
    try {
      return await Promise.race([lines.question(question), new Promise<string>((done) => lines.once("close", () => done("")))]);
    } finally {
      lines.close();
    }
  },
});
