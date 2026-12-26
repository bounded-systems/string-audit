// The two cache-invariant CI steps pipe `node audit.mjs` into a grep for a
// zero-miss count, matched against the render line at verbs.mjs:154
// (`cache: N hit (free) · M miss (= API calls this run)`). This reads the
// grep patterns straight out of ci.yml and checks each one against sample
// render lines, so a pattern that is not exact to the count fails here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ciPath = fileURLToPath(new URL(".github/workflows/ci.yml", import.meta.url));
const ci = readFileSync(ciPath, "utf8");
const patterns = [...ci.matchAll(/audit\.mjs[^\n]*\| *grep -qF? "([^"]+)"/g)].map((m) => m[1]);
assert.ok(patterns.length >= 2, "ci.yml must still carry the two cache-invariant grep steps");

const line = (misses) => `  cache: 5 hit (free) · ${misses} miss (= API calls this run)`;

for (const pattern of patterns) {
  assert.ok(line(0).includes(pattern), `pattern ${JSON.stringify(pattern)} must still match a true 0-miss line`);
  assert.ok(!line(10).includes(pattern), `pattern ${JSON.stringify(pattern)} must not match a 10-miss line`);
  assert.ok(!line(20).includes(pattern), `pattern ${JSON.stringify(pattern)} must not match a 20-miss line`);
}

console.log(`ok: ${patterns.length} cache-invariant grep pattern(s) in ci.yml match only an exact 0-miss line`);
