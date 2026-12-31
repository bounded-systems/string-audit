// Load a catalog of typed symbols from either:
//   - native:  { "sym": { "type": "headline", "value": "…" } }
//   - DTCG content tokens (e.g. @bounded-systems/brand content/strings.json):
//              { "sym": { "$value": "…", "$description": "…" } }  → type inferred from the key
// Either may sit in nested groups; the symbol is then the dotted path ("group.sym").
// Normalizes to { sym: { type, value } }.  CATALOG=<path> selects the source.
import { readFileSync } from "node:fs";

const inferType = (key) =>
  /tagline/i.test(key) ? "tagline" :
  /\bname\b/i.test(key) ? "name" :
  /desc|meta/i.test(key) ? "meta" :
  /headline|hero/i.test(key) ? "headline" :
  /cta|button/i.test(key) ? "cta" :
  /thesis|statement|claim/i.test(key) ? "claim" : "body";

export function loadCatalog(path) {
  const out = {};
  const add = (key, symbol) => {
    if (Object.hasOwn(out, key)) throw new Error(`catalog: two tokens are named "${key}" in ${path}`);
    out[key] = symbol;
  };
  const collect = (group, prefix) => {
    for (const [k, v] of Object.entries(group)) {
      if (k.startsWith("$") || !v || typeof v !== "object") continue;
      const key = prefix + k;
      if ("value" in v) add(key, { type: v.type || inferType(key), value: v.value });          // native
      else if ("$value" in v) add(key, { type: v.type || v.$type || inferType(key), value: v.$value }); // DTCG
      else collect(v, `${key}.`); // a group
    }
  };
  collect(JSON.parse(readFileSync(path, "utf8")), "");
  return out;
}
