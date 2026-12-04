// Builds the pruned PILOT deploy commit: a parentless commit holding only what the web service needs to
// build and run (allow-list below), then scans every file in it for workbooks, data files and secrets.
// The commit has no parent, so cloning its branch fetches nothing else (no source-material, no history).
//
//   node scripts/pilot/build-deploy-tree.mjs [--source <commit>] [--branch pilot/render] [--check-only]
//
// Prints the new commit and its tree; with --check-only it only scans <source>'s allow-listed files.
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const source = opt("source", "HEAD");
const branch = opt("branch", "pilot/render");
const checkOnly = args.includes("--check-only");
const git = (argv, input) => execFileSync("git", argv, { encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024 }).trim();

// Everything the build and the running service read. Nothing else is deployed.
const ALLOW = [
  /^src\//, /^public\//,
  /^package\.json$/, /^package-lock\.json$/, /^next\.config\.ts$/, /^tsconfig\.json$/,
  /^render\.yaml$/, /^\.gitignore$/, /^\.gitattributes$/, /^\.env\.example$/, /^AGENTS\.md$/,
  // Imported by src/ (tsconfig paths): the reviewed report field map (metadata only) and synthetic fixtures.
  /^docs\/phase1\/field-map\.json$/, /^fixtures\/synthetic\/phase2\.json$/,
  /^docs\/pilot\/RENDER_PILOT\.md$/,
];
// File types that may only appear as app assets.
const BINARY_OK = /^(public\/.*\.(png|webp|ico|svg)|src\/.*\.(woff2?|png|svg))$/;
const FORBIDDEN_NAME = /\.(xlsx|xlsm|xls|csv|tsv|ods|ogg|opus|m4a|mp4|jpg|jpeg|pdf|sql|dump|bak)$|(^|\/)\.env(?!\.example$)/i;
const FORBIDDEN_TEXT = [
  [/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, "JWT"],
  [/sb_secret_[A-Za-z0-9_-]{10,}/, "Supabase secret key"],
  [/sb_publishable_[A-Za-z0-9_-]{10,}/, "Supabase publishable key (belongs in the dashboard, not Git)"],
  [/rnd_[A-Za-z0-9]{20,}/, "Render API key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/postgres(ql)?:\/\/[^\s"'`]*:[^\s"'`@]+@/, "database URL with a password"],
  [/xitryskkqgtkpdawddqe/, "the shared hosted project ref"],
];

const entries = git(["ls-tree", "-r", "-z", "--full-tree", source]).split("\0").filter(Boolean).map((line) => {
  const [meta, file] = line.split("\t");
  const [mode, type, sha] = meta.split(" ");
  return { mode, type, sha, file };
});
const kept = entries.filter((e) => e.type === "blob" && ALLOW.some((re) => re.test(e.file)));
const problems = [];
for (const e of kept) {
  if (FORBIDDEN_NAME.test(e.file)) problems.push(`${e.file}: file type not allowed in the deploy tree`);
  const bytes = execFileSync("git", ["cat-file", "blob", e.sha], { maxBuffer: 64 * 1024 * 1024 });
  if (bytes.includes(0)) { if (!BINARY_OK.test(e.file)) problems.push(`${e.file}: binary file outside the app assets`); continue; }
  const text = bytes.toString("utf8");
  for (const [re, what] of FORBIDDEN_TEXT) if (re.test(text)) problems.push(`${e.file}: contains ${what}`);
}
const dropped = entries.length - kept.length;
console.log(`Source ${git(["rev-parse", "--short", source])}: ${kept.length} files kept, ${dropped} left out.`);
for (const top of [...new Set(entries.filter((e) => !kept.includes(e)).map((e) => e.file.split("/")[0]))].sort()) console.log(`  left out: ${top}`);
if (problems.length) {
  console.error(`Deploy tree refused:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log("Scan: no workbook, data file, environment file, key, token or database password in the kept files.");
if (checkOnly) process.exit(0);

const index = `${git(["rev-parse", "--git-dir"])}/pilot-deploy-index`;
const env = { ...process.env, GIT_INDEX_FILE: index };
execFileSync("git", ["read-tree", "--empty"], { env });
execFileSync("git", ["update-index", "--index-info"], { env, input: kept.map((e) => `${e.mode} ${e.sha}\t${e.file}`).join("\n") + "\n" });
const tree = execFileSync("git", ["write-tree"], { env, encoding: "utf8" }).trim();
const full = git(["rev-parse", source]);
const commit = git(["commit-tree", tree, "-m", `Maarif pilot deploy tree from ${full}\n\nPruned for the free Render pilot: application source, public assets, build configuration,\nthe report field map and synthetic fixtures only. No workbooks, operating data or secrets.\nBuilt by scripts/pilot/build-deploy-tree.mjs.`]);
git(["update-ref", `refs/heads/${branch}`, commit]);
console.log(`Deploy commit ${commit} (tree ${tree}) on ${branch}.`);
