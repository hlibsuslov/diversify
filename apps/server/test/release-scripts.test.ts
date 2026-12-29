import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = (name: string) => join(import.meta.dirname, "../../../scripts/release", name);
const run = (name: string, args: string[], options: { cwd?: string; env?: Record<string, string> } = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script(name), ...args], {
    encoding: "utf8",
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
  });
  return { status, stdout, stderr };
};

describe("the release notes", () => {
  const digest = `sha256:${"a".repeat(64)}`;
  const env = { GITHUB_REPOSITORY: "hlibsuslov/diversify", IMAGE: "ghcr.io/hlibsuslov/diversify", DIGEST: digest };

  it("are the version's section of the changelog, with links to the tagged files", () => {
    const { stdout } = run("notes.mjs", ["0.2.0"], { env });
    expect(stdout.startsWith("\n### Added\n")).toBe(true);
    expect(stdout).not.toContain("## [0.1.0]");
    const { stdout: rc } = run("notes.mjs", ["v0.3.0-rc.1"], { env });
    expect(rc).toContain("](https://github.com/hlibsuslov/diversify/blob/v0.3.0-rc.1/UPGRADING.md)");
  });

  it("show the pull command and fold the digest, the signature and the SBOM", () => {
    const { stdout } = run("notes.mjs", ["0.2.0"], { env });
    const [open, folded] = stdout.split("<details>");
    expect(open).toContain("docker pull ghcr.io/hlibsuslov/diversify:0.2.0");
    expect(open).not.toContain(digest);
    expect(folded).toContain(`cosign verify ghcr.io/hlibsuslov/diversify@${digest} \\`);
    expect(folded).toContain("SBOM");
  });

  it("are refused for a version the changelog does not have", () => {
    expect(run("notes.mjs", ["9.9.9"], { env })).toMatchObject({ status: 1, stdout: "" });
  });
});

describe("the name of a release", () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "diversify-tag-"));
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "v3.0.0: not a tag's message");
    git("-c", "tag.gpgSign=false", "tag", "-a", "v1.0.0", "-m", "v1.0.0: A new panel\n\nMore about it.");
    git("-c", "tag.gpgSign=false", "tag", "-a", "v2.0.0", "-m", "v2.0.0");
    git("-c", "tag.gpgSign=false", "tag", "v3.0.0");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it.each([
    ["v1.0.0", "v1.0.0: A new panel"],
    ["v2.0.0", "v2.0.0"],
    ["v3.0.0", "v3.0.0"],
  ])("%s is called %s", (tag, name) => {
    expect(run("title.mjs", [tag], { cwd: repo }).stdout).toBe(`${name}\n`);
  });

  it("is refused for a tag that is not there", () => {
    expect(run("title.mjs", ["v4.0.0"], { cwd: repo })).toMatchObject({ status: 1, stdout: "" });
  });
});

describe("the title of a pull request", () => {
  const status = (title: string) => run("pr-title.mjs", [], { env: { PR_TITLE: title } }).status;

  it.each([
    "feat(web): search deposit addresses",
    "feat!: remove the former accrue names",
    "chore(release): v0.4.0",
    "ci(deps): bump actions/checkout from 7.0.1 to 8.0.0",
    // Dependabot writes long ones.
    "chore(deps): bump the minor-and-patch group across 1 directory with 12 updates",
  ])("takes %s", (title) => expect(status(title)).toBe(0));

  it.each([
    "",
    "Deposits on other networks, softer small buys",
    "feature: search deposit addresses",
    "fix: stuff",
    "fix: a refused buy returns its money.",
    "chore(release): the new version",
    `feat: ${"a long story ".repeat(8)}`.trim(),
  ])("refuses %s", (title) => expect(status(title)).toBe(1));
});
