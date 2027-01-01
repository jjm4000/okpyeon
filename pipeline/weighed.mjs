// The hash of what weigh.mjs reads from the repo. weigh.mjs writes it into
// extension/weights.js, and test/lookup.test.mjs compares it, so the weights
// cannot go out of step with the word tables unnoticed.

import { createHash } from "node:crypto";
import fs from "node:fs";

const FILES = ["extension/data/words.json", "extension/data/native.json", "extension/data/hanja.json", "pipeline/run_leads.json"];

/** One hash of the files' values: neither line endings nor the version of a build count. */
export function hashOfTables() {
  const hash = createHash("sha256");
  for (const file of FILES) {
    const { version, ...table } = JSON.parse(fs.readFileSync(new URL("../" + file, import.meta.url), "utf8"));
    hash.update(JSON.stringify(table));
  }
  return hash.digest("hex").slice(0, 16);
}
