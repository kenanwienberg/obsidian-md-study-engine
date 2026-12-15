// Writes the GitHub release description for one tag.
// Usage: node scripts/release-notes.mjs --tag 0.2.6-beta.5 [--sha <commit>] [--out notes.md]
// Needs full git history with tags (actions/checkout with fetch-depth: 0) and, for
// pull request summaries, the `gh` CLI with GH_TOKEN and GITHUB_REPOSITORY set.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { buildReleaseNotes, prNumbersFromCommits, previousTag } from "./release-notes-lib.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => {
    if (arg.startsWith("--")) pairs.push([arg.slice(2), all[i + 1]]);
    return pairs;
  }, []),
);
const tag = args.tag;
if (!tag) {
  console.error("Missing --tag");
  process.exit(1);
}

const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const repo = process.env.GITHUB_REPOSITORY ?? "kenanwienberg/obsidian-md-study-engine";
const sha = git("rev-parse", `${args.sha ?? "HEAD"}^{commit}`);
const tags = git("tag", "--list").split("\n").filter(Boolean).filter((t) => t !== tag);
const previous = previousTag(tag, tags);

let changelog = "";
try {
  changelog = git("show", `${sha}:CHANGELOG.md`);
} catch {
  console.warn("No CHANGELOG.md at", sha);
}

const range = previous ? `${previous}..${sha}` : sha;
const subjects = git("log", "--format=%s", range).split("\n").filter(Boolean);
const prs = [];
for (const number of prNumbersFromCommits(subjects)) {
  try {
    const pr = JSON.parse(
      execFileSync("gh", ["api", `repos/${repo}/pulls/${number}`], { encoding: "utf8" }),
    );
    if (pr.merged_at) prs.push({ number, title: pr.title, body: pr.body, url: pr.html_url });
  } catch (error) {
    console.warn(`Could not read PR #${number}:`, error instanceof Error ? error.message : error);
  }
}

const notes = buildReleaseNotes({ tag, previous, repo, sha, changelog, prs });
if (args.out) writeFileSync(args.out, notes);
else process.stdout.write(notes);
console.error(`Release notes for ${tag}: previous ${previous ?? "none"}, ${prs.length} PR(s).`);
