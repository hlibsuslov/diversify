/**
 * A real diversify server for end-to-end tests, as a child process.
 *
 * Isolation: a fresh temporary data directory, loopback, a free port, paper mode and only the simulator chain. The
 * environment is built here: no DIVERSIFY_ / ACCRUE_ variable of the machine reaches the server, and it runs
 * src/main.ts directly, without the `--env-file-if-exists=../../.env` of the package scripts, so the repository's .env
 * is never read.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const WEB_ROOT = resolve(import.meta.dirname, "../..");
const SERVER_ROOT = resolve(WEB_ROOT, "../server");
const STARTUP_TIMEOUT_MS = 60_000;

export interface RealServer {
  url: string;
  /** The first sign-in setup code, read from the server's output. Single use. */
  setupCode: string;
  stop(): Promise<void>;
}

/** The machine's environment without anything that configures diversify, the Vite build or Node itself. */
export function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(DIVERSIFY_|ACCRUE_|VITE_|NODE_OPTIONS$)/i.test(name)));
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (typeof address === "object" && address ? done(address.port) : fail(new Error("No free port"))));
    });
  });
}

/** Resolves with the setup code once the server says it is listening; rejects if it exits or takes too long. */
function waitForStartup(server: ChildProcess): Promise<string> {
  return new Promise((done, fail) => {
    let output = "";
    const stop = () => {
      clearTimeout(timer);
      server.stdout?.off("data", read);
      server.stderr?.off("data", read);
      server.off("exit", exited);
    };
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const code = /First sign-in setup code: ([0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4})/.exec(output)?.[1];
      if (code && output.includes("diversify is running at")) {
        stop();
        done(code);
      }
    };
    const exited = (code: number | null) => {
      stop();
      fail(new Error(`The server exited with ${code} before it was ready:\n${output}`));
    };
    const timer = setTimeout(() => {
      stop();
      fail(new Error(`The server did not start in ${STARTUP_TIMEOUT_MS / 1000} s:\n${output}`));
    }, STARTUP_TIMEOUT_MS);
    server.stdout?.on("data", read);
    server.stderr?.on("data", read);
    server.once("exit", exited);
  });
}

/** Starts a server on a fresh data directory that serves the panel built in `webDir`. */
export async function startServer(webDir: string): Promise<RealServer> {
  const dataDir = mkdtempSync(join(tmpdir(), "diversify-e2e-data-"));
  const port = await freePort();
  const server = spawn(process.execPath, ["src/main.ts"], {
    cwd: SERVER_ROOT,
    env: {
      ...cleanEnv(),
      DIVERSIFY_DATA_DIR: dataDir,
      DIVERSIFY_WEB_DIR: webDir,
      DIVERSIFY_HOST: "127.0.0.1",
      DIVERSIFY_PORT: String(port),
      DIVERSIFY_CHAINS: "mock",
      DIVERSIFY_AUTH: "wallet",
      // Stated, not left to the default: these tests never trade live.
      DIVERSIFY_ALLOW_LIVE: "false",
      // Scan and plan twice a second, so a simulated deposit is bought within seconds.
      DIVERSIFY_POLL_MS: "500",
      DIVERSIFY_POLL_IDLE_MS: "500",
      DIVERSIFY_SHUTDOWN_GRACE_SEC: "2",
    },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<void>((done) => server.once("exit", () => done()));
  const remove = () => rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  const started = waitForStartup(server);
  // Keep reading once started, so the server never blocks on a full pipe.
  server.stdout.resume();
  server.stderr.resume();
  let setupCode: string;
  try {
    setupCode = await started;
  } catch (err) {
    server.kill();
    await exited;
    remove();
    throw err;
  }
  return {
    url: `http://127.0.0.1:${port}`,
    setupCode,
    async stop() {
      // SIGTERM: a clean shutdown on Linux and macOS, an immediate stop on Windows. The database files stay locked on
      // Windows until the process is gone, hence the wait before deleting.
      if (server.exitCode === null && server.signalCode === null) server.kill("SIGTERM");
      await exited;
      remove();
    },
  };
}
