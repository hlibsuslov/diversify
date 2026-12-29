// The name of a GitHub Release, printed: the first line of the tag's message when it says what the release is about ("v0.4.0: A new panel"),
// the bare tag otherwise. `node scripts/release/title.mjs v0.4.0`
import { execFileSync } from "node:child_process";

const tag = process.argv[2];
if (!tag) {
  console.error("Usage: node scripts/release/title.mjs <tag>");
  process.exit(1);
}
const [type = "", subject = ""] = execFileSync("git", ["for-each-ref", "--format=%(objecttype)%0a%(contents)", `refs/tags/${tag}`], { encoding: "utf8" })
  .split("\n")
  .map((line) => line.trim());
if (!type) {
  console.error(`No tag ${tag} here.`);
  process.exit(1);
}
// A lightweight tag has no message of its own: git shows the commit's.
const named = type === "tag" && subject.startsWith(`${tag}: `) && subject.length > `${tag}: `.length;
if (!named) console.error(`The tag ${tag} names no theme (git tag -s ${tag} -m "${tag}: Theme"): the release is called by its number.`);
console.log(named ? subject : tag);
