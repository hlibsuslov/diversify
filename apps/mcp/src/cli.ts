#!/usr/bin/env node
// `diversify`: the same tools as the MCP server, as shell commands (docs/design/cli.md).
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { configFiles } from "./cli/config-files.ts";
import { EXIT } from "./cli/exit.ts";
import { runCli, type CliIo } from "./cli/run.ts";

function deviceName(): string {
  try {
    return `${userInfo().username}@${hostname()}`;
  } catch {
    return hostname();
  }
}

/** A line typed without showing it. Ctrl+C leaves the program, Ctrl+D gives up. */
function readHidden(question: string): Promise<string | null> {
  const { stdin, stderr } = process;
  return new Promise((done) => {
    let typed = "";
    const finish = (value: string | null) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write("\n");
      done(value);
    };
    const onData = (chunk: Buffer) => {
      // Arrows and the like come as several characters: none of them belongs to a password.
      for (const c of chunk.toString("utf8").replace(/\x1b(?:\[[0-9;?]*[ -/]*[@-~]|O.|.)?/g, "")) {
        if (c === "\r" || c === "\n") return finish(typed);
        if (c === "\u0003") {
          stdin.setRawMode(false);
          stderr.write("\n");
          process.exit(EXIT.interrupted);
        }
        if (c === "\u0004") return finish(null);
        if (c === "\u007f" || c === "\b") typed = [...typed].slice(0, -1).join("");
        else if (c >= " ") typed += c;
      }
    };
    // Hidden before it is asked for: what is pasted the moment the question shows must not show too.
    stdin.setRawMode(true);
    stderr.write(question);
    stdin.resume();
    stdin.on("data", onData);
  });
}

// `diversify ... | head -1` closes the pipe early: that is the reader's choice, not a failure.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
  process.exit(process.exitCode ?? EXIT.ok);
});
// Nobody reads the warnings any more: the command itself, an emergency stop above all, still goes on.
process.stderr.on("error", () => {});
// The first Ctrl+C ends a wait, so that the answer of what was already sent is still written; the next one ends the program.
let waiting: (() => void) | null = null;
const interrupted = () => {
  const stop = waiting;
  waiting = null;
  if (stop) stop();
  else process.exit(EXIT.interrupted);
};
process.on("SIGINT", interrupted);

const io: CliIo = {
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  outIsTerminal: process.stdout.isTTY === true,
  canAsk: process.stdin.isTTY === true && process.stderr.isTTY === true,
  askSecret: readHidden,
  files: configFiles(process.env),
  newFile: (path) => {
    const fd = openSync(path, "wx", 0o600);
    return {
      save: (content) => {
        writeFileSync(fd, content);
        closeSync(fd);
      },
      discard: () => {
        closeSync(fd);
        unlinkSync(path);
      },
    };
  },
  inIsTerminal: process.stdin.isTTY === true,
  columns: process.stdout.columns,
  onInterrupt: (listener) => {
    waiting = listener;
    // A program that starts this one stops it with SIGTERM when its own time is up.
    process.on("SIGTERM", interrupted);
    return () => {
      waiting = null;
      process.off("SIGTERM", interrupted);
    };
  },
  deviceName: deviceName(),
  wait: (ms) => sleep(ms),
  readFile: (path) => readFileSync(path, "utf8"),
  readStdin: () => text(process.stdin),
  serveMcp: async (mode) => {
    // Over HTTP the server has its own way to stop.
    if (mode.kind === "http") process.off("SIGINT", interrupted);
    const { serveMcp } = await import("./serve.ts");
    await serveMcp(mode, io.env, io.files);
  },
  textFile: {
    read: (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
    write: (path, content) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    },
  },
  run: (command, args, quiet = false) =>
    new Promise((done, failed) => {
      const child = spawn(command, args, { stdio: quiet ? "ignore" : "inherit" });
      child.on("error", (error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? done(null) : failed(error)));
      child.on("exit", (code) => done(code ?? EXIT.failed));
    }),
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
};

io.interactive =
  process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== "dumb"
    ? async (commands, open) => {
        // Read only when used: a script's command stays quick.
        const [{ openTty }, { runInteractive }] = await Promise.all([import("./cli/ui/tty.ts"), import("./cli/ui/app.ts")]);
        const terminal = openTty(process.env)!;
        process.on("exit", terminal.close);
        for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(EXIT.interrupted));
        try {
          return await runInteractive(commands, io, terminal.tty, open);
        } finally {
          process.off("exit", terminal.close);
          terminal.close();
        }
      }
    : undefined;

process.exitCode = await runCli(process.argv.slice(2), io);
