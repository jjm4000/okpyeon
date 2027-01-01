// Every word and character of an earlier release must still be found by a
// saved list: `node pipeline/check_saved_keys.mjs v1.5.0`. Reads that
// release's tables from git and repairs its keys as an update does. Lists
// the ones that stay unknown and exits 1, unless pairs.json drops them.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { repairSavedKeys } from "../extension/saved.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tag = process.argv[2];
if (!tag) throw new Error("which release? e.g. v1.5.0");
const read = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, "extension", "data", `${name}.json`), "utf8"));
const before = (name) => JSON.parse(execFileSync("git", ["show", `${tag}:extension/data/${name}.json`],
  { cwd: ROOT, maxBuffer: 1 << 28, encoding: "utf8" }));

const data = { hanja: read("hanja"), words: read("words"), variants: read("variants"), native: read("native") };
const old = { word: before("words").words, char: before("hanja").chars };
// Native words can be saved since 1.6.
if (Number(tag.replace(/^v1\.(\d+).*$/, "$1")) >= 6) old.native = before("native").words;
const tables = { word: data.words.words, char: data.hanja.chars, native: data.native.words };
const pairs = JSON.parse(fs.readFileSync(path.join(ROOT, "pipeline", "pairs.json"), "utf8"));
const dropped = new Set(Object.values(pairs.drop).flat().map((pair) => pair.split(" ")[0]));

let lost = 0;
for (const kind of Object.keys(old)) {
  const keys = Object.keys(old[kind]);
  const items = keys.map((key, i) => ({ id: `i${i}`, kind, key, folderId: "f0", addedAt: 0 }));
  const { state, changed } = repairSavedKeys({ items }, data);
  const gone = state.items.filter((item) => !Object.hasOwn(tables[item.kind], item.key)).map((item) => item.key)
    .filter((key) => !dropped.has(key));
  lost += gone.length;
  console.log(`${kind}: ${keys.length} in ${tag}, ${changed} under another key now, ${gone.length} lost ${gone.join(" ")}`);
}
process.exitCode = lost > 0 ? 1 : 0;
