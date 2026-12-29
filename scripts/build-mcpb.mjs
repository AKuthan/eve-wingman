// Builds the one-click Claude Desktop bundle (.mcpb): dist/, web/, the production node_modules and
// manifest.json in one zip. The credential store add-on (@napi-rs/keyring) is a native module, so a bundle
// only works on the operating system and CPU it was built on; the file name says which.
// Usage: npm run mcpb   (after `npm run build`; needs network for `npm ci` and the mcpb packer)
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const stage = fileURLToPath(new URL("../.mcpb-build/", import.meta.url));
const out = `eve-wingman-${process.platform}-${process.arch}.mcpb`;
const run = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: "inherit" });

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (manifest.version !== pkg.version) throw new Error(`manifest.json version ${manifest.version} differs from package.json ${pkg.version}`);

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
const skip = (src) => !/[\\/]dist[\\/]test([\\/]|$)/.test(src) && !src.endsWith(".map");
for (const dir of ["dist", "web"]) cpSync(new URL(`../${dir}/`, import.meta.url), `${stage}${dir}`, { recursive: true, filter: skip });
for (const file of ["package-lock.json", "LICENSE", "README.md"]) cpSync(new URL(`../${file}`, import.meta.url), `${stage}${file}`);
// The bundle runs on the platform it is packed on only.
writeFileSync(`${stage}manifest.json`, JSON.stringify({ ...manifest, compatibility: { ...manifest.compatibility, platforms: [process.platform] } }, null, 2) + "\n");
// package.json is needed at run time ("type": "module"); the scripts are dropped so nothing builds in the stage.
const { scripts: _scripts, devDependencies: _dev, ...runtimePkg } = pkg;
writeFileSync(`${stage}package.json`, JSON.stringify(runtimePkg, null, 2) + "\n");

run("npm ci --omit=dev --ignore-scripts --no-audit --no-fund", stage);
run(`npx -y @anthropic-ai/mcpb validate "${stage}manifest.json"`);
run(`npx -y @anthropic-ai/mcpb pack "${stage.replace(/[\\/]$/, "")}" "${root}${out}"`);
console.log(`\nBuilt ${out}. Double-click it (or drag it into Claude Desktop > Settings > Extensions) to install.`);
