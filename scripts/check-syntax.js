import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const roots = ["bin", "extension-template", "scripts", "src", "test", "web"];
const ignored = new Set(["node_modules", ".git", ".wrangler", ".build", "dist", "work", "coverage", "Resources", "resources"]);

function collect(directory) {
  const files = [];
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  for (const entry of entries) {
    if (entry.isSymbolicLink() || ignored.has(entry.name)) continue;
    const candidate = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collect(candidate));
    else if (entry.isFile() && /\.(?:js|mjs)$/.test(entry.name)) files.push(candidate);
  }
  return files;
}

const files = roots.flatMap((directory) => collect(path.join(root, directory)));
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
  if (result.status !== 0 || result.error) failed += 1;
}
console.log(`Syntax: ${files.length - failed}/${files.length} files passed (${process.version}, ${process.platform}).`);
if (failed || files.length === 0) process.exitCode = 1;
