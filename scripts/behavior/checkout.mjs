/** Two versions of the code side by side: each commit in a git worktree of its own, with its own dependencies. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const REPO = resolve(import.meta.dirname, "../..");
const made = [];
const git = (...args) => exec("git", args, { cwd: REPO });

/** Where the version is: a new worktree at `dir` for a commit, or the directory itself when `rev` is one that has the server. */
export async function checkout(rev, dir) {
  if (existsSync(join(rev, "apps/server/src/app.ts"))) return resolve(rev);
  const sha = (await git("rev-parse", "--verify", `${rev}^{commit}`)).stdout.trim();
  await git("worktree", "add", "--detach", dir, sha);
  made.push(dir);
  await exec("pnpm", ["install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts", "--filter", "@diversify/server..."], { cwd: dir });
  return dir;
}

export async function removeCheckouts() {
  for (const dir of made.splice(0)) await git("worktree", "remove", "--force", dir).catch((err) => console.error(String(err)));
}
