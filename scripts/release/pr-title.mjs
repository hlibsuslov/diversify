// A pull request's title becomes the commit on main, so it has to read well there: Conventional Commits, then what changes in plain words.
// CI passes it in PR_TITLE (.github/workflows/pr-title.yml); by hand: `node scripts/release/pr-title.mjs "feat(web): search deposit addresses"`
const TYPES = ["feat", "fix", "perf", "refactor", "docs", "test", "ci", "build", "chore", "revert"];
// GitHub cuts a commit's title in its lists after this many characters.
const LONGEST = 72;

/** What is wrong with the title, or null. */
function problem(title) {
  const parts = /^([a-z]+)(?:\(([\w./-]+)\))?!?: (\S.*)$/.exec(title);
  if (!parts) return `start with "type: ", "type(scope): " or, for a breaking change, "type!: "`;
  const [, type, scope, text] = parts;
  if (!TYPES.includes(type)) return `"${type}" is not a type; use one of ${TYPES.join(", ")}`;
  if (type === "chore" && scope === "release") return /^v\d+\.\d+\.\d+(-[\w.-]+)?$/.test(text) ? null : `a release is "chore(release): v0.4.0"`;
  if (text.split(/\s+/).length < 3) return "say what changes for the person who uses it, in three words or more";
  if (/[.\s]$/.test(text)) return "end without a full stop";
  // Dependabot writes its own names and versions.
  if (title.length > LONGEST && !/^deps(-dev)?$/.test(scope ?? ""))
    return `${title.length} characters; keep it to ${LONGEST}, the rest belongs in the description`;
  return null;
}

const title = process.argv[2] ?? process.env.PR_TITLE ?? "";
const wrong = problem(title);
if (wrong) {
  console.error(`The pull request's title becomes the commit on main. Please change it: ${wrong}.`);
  console.error('For example: "feat(web): search deposit addresses", "fix: a refused buy returns its money once". Rules: docs/RELEASING.md');
  process.exit(1);
}
console.log("The title reads well as a commit.");
