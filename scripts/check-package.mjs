// Checks what `npm pack` would publish: the CLI and the dashboard are in, tests and source maps are out,
// and the version matches the one the code reports. Run by `npm run pack:check` and before every publish.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));
// --ignore-scripts: the caller has just built; the listing must not depend on a second build.
const [pack] = JSON.parse(execSync("npm pack --dry-run --json --ignore-scripts", { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
const files = new Set(pack.files.map((f) => f.path.replace(/\\/g, "/")));

const problems = [];
const need = ["package.json", "README.md", "LICENSE", "dist/cli.js", "dist/server.js", "dist/onboarding.js", "web/index.html", "web/app.js", "web/style.css"];
for (const f of need) if (!files.has(f)) problems.push(`missing from the package: ${f}`);
for (const f of files) {
  if (f.startsWith("dist/test/")) problems.push(`test file in the package: ${f}`);
  if (f.endsWith(".map")) problems.push(`source map in the package: ${f}`);
  if (f.startsWith("src/") || f.startsWith("scripts/") || f.startsWith(".")) problems.push(`unexpected file in the package: ${f}`);
}
if (pkg.bin?.["eve-wingman"] !== "dist/cli.js") problems.push("package.json bin.eve-wingman must be dist/cli.js");
if (!read("dist/cli.js").startsWith("#!/usr/bin/env node")) problems.push("dist/cli.js does not start with the node shebang");
const version = /APP_VERSION = "([^"]+)"/.exec(read("src/config.ts"))?.[1];
if (version !== pkg.version) problems.push(`package.json version ${pkg.version} differs from APP_VERSION ${version} in src/config.ts`);
let manifest;
try {
  manifest = JSON.parse(read("manifest.json"));
} catch {
  /* no Claude Desktop bundle manifest: nothing to compare */
}
if (manifest && manifest.version !== pkg.version) problems.push(`manifest.json version ${manifest.version} differs from package.json ${pkg.version}`);

if (problems.length) {
  console.error(problems.map((p) => `- ${p}`).join("\n"));
  process.exit(1);
}
console.log(`${pack.name}@${pack.version}: ${files.size} files, ${(pack.size / 1024).toFixed(0)} kB packed, ${(pack.unpackedSize / 1024).toFixed(0)} kB unpacked. OK`);
