// Builds the static demo (web/ with sample data only) into _site/ for GitHub Pages.
// The only change to the files is the data-demo attribute, which app.js reads.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../web/", import.meta.url));
const site = fileURLToPath(new URL("../_site/", import.meta.url));
const tag = '<html lang="en">';

const html = readFileSync(`${web}index.html`, "utf8");
if (!html.includes(tag)) throw new Error(`web/index.html does not contain ${tag}`);

// The demo shows every panel: a sample without these would leave the newest ones empty.
const sample = JSON.parse(readFileSync(`${web}sample-summary.json`, "utf8"));
for (const key of ["notifications", "losses"]) {
  if (!Array.isArray(sample[key]?.characters)) throw new Error(`web/sample-summary.json has no ${key} example`);
}

rmSync(site, { recursive: true, force: true });
cpSync(web, site, { recursive: true });
writeFileSync(`${site}index.html`, html.replace(tag, '<html lang="en" data-demo>'));
console.log(`Demo built in ${site}`);
