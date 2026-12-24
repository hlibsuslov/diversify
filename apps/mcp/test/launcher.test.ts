import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** bin/diversify, with stand-ins for `node` and `docker` that say how they were called. */
const LAUNCHER = fileURLToPath(new URL("../../../bin/diversify", import.meta.url));
let dir: string;
const program = (folder: string, name: string, body: string) => {
  mkdirSync(join(dir, folder), { recursive: true });
  const path = join(dir, folder, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};
const nodeOf = (version: string) => `if [ "$1" = -v ]; then echo ${version}; exit; fi\necho "node $*"`;
/** Runs only the container called `running`. */
const dockerOf = (running: string) =>
  `if [ "$1" = container ]; then for last; do :; done; [ "$last" = "${running}" ] && echo true || echo false; exit; fi\necho "docker $*"; echo "launcher $DIVERSIFY_LAUNCHER"`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "launcher-"));
  program("new", "node", nodeOf("v24.1.0"));
  program("old", "node", nodeOf("v22.9.0"));
  program("docker", "docker", dockerOf("diversify"));
  program("demand", "docker", dockerOf("diversify-on-demand"));
  program("stopped", "docker", dockerOf("nothing"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function start(folders: string[], args: string[], env: Record<string, string> = {}, path = LAUNCHER) {
  const PATH = [...folders.map((f) => join(dir, f)), "/usr/bin", "/bin"].join(":");
  const { status, stdout, stderr } = spawnSync("/bin/sh", [path, ...args], { encoding: "utf8", env: { PATH, ...env } });
  return { status, stdout, stderr };
}

describe.skipIf(process.platform === "win32")("bin/diversify", () => {
  it("runs with a Node that is new enough, from a link anywhere too, and passes the words as they are", () => {
    const wanted = `node ${LAUNCHER.replace(/bin\/diversify$/, "apps/mcp/src/cli.ts")} run Weekly mix\n`;
    expect(start(["new", "docker"], ["run", "Weekly mix"])).toMatchObject({ status: 0, stdout: wanted });
    symlinkSync(LAUNCHER, join(dir, "absolute"));
    symlinkSync("../absolute", join(dir, "new", "relative"));
    expect(start(["new"], ["run", "Weekly mix"], {}, join(dir, "new", "relative")).stdout).toBe(wanted);
  });

  it("goes into the running container otherwise, without a terminal of its own and without this shell's engine address", () => {
    const r = start(["old", "docker"], ["mcp", "serve"], { DIVERSIFY_URL: "http://elsewhere" });
    expect(r.stdout).toMatch(/^docker exec -i -e DIVERSIFY_LAUNCHER .*diversify node apps\/mcp\/src\/cli\.ts mcp serve\n/);
    expect(r.stdout).not.toMatch(/ -t | -it |DIVERSIFY_URL/);
    expect(r.stdout).toContain(`launcher ${LAUNCHER}\n`);
    expect(start(["old", "demand"], ["status"]).stdout).toContain(" diversify-on-demand node ");
  });

  it("does as DIVERSIFY_RUN and DIVERSIFY_CONTAINER say", () => {
    expect(start(["new", "docker"], ["status"], { DIVERSIFY_RUN: "docker" }).stdout).toMatch(/^docker exec/);
    expect(start(["old", "docker"], ["status"], { DIVERSIFY_RUN: "node" }).stdout).toMatch(/^node /);
    expect(start(["old", "docker"], ["status"], { DIVERSIFY_CONTAINER: "other" }).status).toBe(127);
    expect(start(["new"], ["status"], { DIVERSIFY_RUN: "podman" }).status).toBe(2);
  });

  it("says both ways out when it has nothing to run with", () => {
    const r = start(["old", "stopped"], ["status"]);
    expect(r).toMatchObject({ status: 127, stdout: "" });
    expect(r.stderr).toMatch(/docker compose up -d[\s\S]*pnpm install/);
  });
});
