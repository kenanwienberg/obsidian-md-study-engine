// Fails when manifest.json and versions.json disagree about the current release's minAppVersion.
import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const versions = JSON.parse(readFileSync("versions.json", "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));

const problems = [];
if (pkg.version !== manifest.version) {
  problems.push(`package.json version ${pkg.version} != manifest.json version ${manifest.version}`);
}
const mapped = versions[manifest.version];
if (mapped === undefined) {
  problems.push(`versions.json has no entry for ${manifest.version}`);
} else if (mapped !== manifest.minAppVersion) {
  problems.push(
    `versions.json maps ${manifest.version} to ${mapped}, but manifest.json minAppVersion is ${manifest.minAppVersion}`,
  );
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`Version check failed: ${problem}`);
  process.exit(1);
}
console.log(`Versions consistent: ${manifest.version} requires Obsidian ${manifest.minAppVersion}.`);
