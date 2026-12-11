/**
 * Global setup: builds the panel once for the "real" project. Every worker of that project starts its own server on
 * this build (server-process.ts); global-teardown.ts deletes it.
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanEnv, WEB_ROOT } from "./server-process.ts";

export default async function globalSetup(): Promise<void> {
  const webDir = join(mkdtempSync(join(tmpdir(), "diversify-e2e-web-")), "web");
  process.env.E2E_WEB_DIR = webDir;
  const vite = join(dirname(createRequire(join(WEB_ROOT, "package.json")).resolve("vite/package.json")), "bin", "vite.js");
  await new Promise<void>((done, fail) => {
    const build = spawn(process.execPath, [vite, "build", "--outDir", webDir, "--emptyOutDir", "--logLevel", "error"], {
      cwd: WEB_ROOT,
      env: cleanEnv(),
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    build.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    build.once("error", fail);
    build.once("exit", (code) => (code === 0 ? done() : fail(new Error(`vite build exited with ${code}\n${stderr}`))));
  });
}
