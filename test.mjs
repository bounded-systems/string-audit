// Deterministic tests — no network, no key. Verifies the Anthropic path's request
// shape + response parsing (the live call itself is a keyed run, not tested here).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRequest, parseResponse } from "./anthropic.mjs";
import { loadCatalog } from "./catalog.mjs";
import { aiIsms,overclaims, spellCheck, proofread, readability, registryDrift, vocabFromToolset, verbVariety, phraseReuse } from "./prose.mjs";
import { valeLint, valeEnabled } from "./vale.mjs";
import { textlintEnabled, textlintLint } from "./textlint.mjs";
import { auditVerb, extractVerb, scanVerb, conceptDriftVerb, registry } from "./verbs.mjs";
import { typeFindings, claimFindings, inferType } from "./types.mjs";
import { matchesTerm, isNamespaced, repoFor, termsFor, isGrounded, groundedBy, ungroundedStat } from "./grounding.mjs";
import { toMcpToolset, toMcpTool, parseArgs } from "@bounded-systems/verbspec";

// request shape
const req = buildRequest({ type: "headline", value: "Hello world", grounding: ["fact-a", "fact-b"] });
assert.equal(req.tool_choice.name, "report", "forces the report tool (structured output)");
assert.ok(/** @type {any} */ (req.tools[0].input_schema).required.includes("score"), "schema requires score");
assert.ok(/** @type {any} */ (req.tools[0].input_schema).required.includes("findings"), "schema requires findings");
// The tool is single-sourced from a VerbSpec (anthropic.mjs, projected via toAnthropicTool);
// pin the exact projected schema so a verbspec/zod bump can't silently drift the contract
// (no $schema pointer; integer 0..10; string[]; additionalProperties:false).
assert.deepEqual(req.tools[0].input_schema, {
  type: "object",
  properties: {
    score: { type: "integer", minimum: 0, maximum: 10, description: "0 = unusable, 10 = excellent for its type." },
    findings: { type: "array", items: { type: "string" }, description: "Concrete, actionable problems. Empty if none." },
  },
  required: ["score", "findings"],
  additionalProperties: false,
}, "report tool projects to the pinned Anthropic contract");
assert.ok(req.system.includes("fact-a") && req.system.includes("fact-b"), "grounding enforced in system prompt");
assert.equal(req.messages[0].content, "Hello world", "audits the given copy");

// response parsing
const ok = parseResponse({ content: [{ type: "tool_use", input: { score: 7, findings: ["x"] } }] });
assert.equal(ok.score, 7);
assert.deepEqual(ok.findings, ["x"]);
assert.throws(() => parseResponse({ content: [{ type: "text", text: "no tool" }] }), /no tool_use/, "rejects a non-tool response");

console.log("✓ anthropic path verified — request shape + response parsing (no live call)");

// Prose checks now return { level, msg }. Helper: does any finding's msg match?
const hits = (findings, re) => findings.some((f) => re.test(f.msg));

// ── prose: the { level, msg } contract ──────────────────────────────────────────
const sample = aiIsms("It isn't a process — it's a door.");
assert.ok(sample.every((f) => f.msg && ["error", "warn", "suggestion"].includes(f.level)), "findings carry { level, msg }");
assert.ok(hits(aiIsms("As an AI language model, I can't help."), /chatbot|refusal/) , "data-driven error rule fires");
assert.ok(aiIsms("As an AI language model, I can't help.").some((f) => f.level === "error"), "chatbot artifact is error-level");

// ── prose: AI-isms (cold-read rule 4) ──────────────────────────────────────────
assert.ok(hits(sample, /antithesis/), "catches \"it isn't X — it's Y\"");
assert.ok(hits(aiIsms("Authoring is the easy part."), /easy.*part/i), "catches \"the easy part\" framing");
assert.ok(hits(aiIsms("Fast, simple, and reliable."), /rule-of-three/), "catches rule-of-three triad");
assert.ok(hits(aiIsms("We leverage a robust, seamless platform."), /filler/), "catches buzzword filler");
assert.ok(hits(aiIsms("Built it — shipped it — loved it — done."), /em-dash/), "catches em-dash cadence (3+)");
assert.ok(hits(aiIsms("It reaches past it — touching files, running a command, doing something else."), /tricolon/), "catches gerund tricolon");
assert.ok(hits(aiIsms("driving whole units of work, not holding a single contract"), /antithesis/), "catches \"X, not Y\" comma-antithesis");
assert.equal(aiIsms("work, not holding the contract").find((f) => /antithesis/.test(f.msg))?.level, "suggestion", "comma-antithesis is suggestion, not warn");
assert.ok(hits(aiIsms("That loop is the point."), /emphatic/), "catches \"is the point\" emphatic closer");
assert.ok(hits(aiIsms("That gap is the whole problem."), /emphatic/), "catches \"is the whole X\" emphatic closer");
assert.ok(hits(aiIsms("This is essentially a no-op."), /filler/), "catches hedge-adverb filler (essentially)");
assert.equal(aiIsms("The boundary an agent acts through").length, 0, "clean copy → no ai-isms");
assert.equal(aiIsms("A capability model — the core idea — applied here.").filter((f) => /em-dash/.test(f.msg)).length, 0, "a single parenthetical em-dash pair is fine");

// ── prose: overclaims (cold-read rule 5 / Lane C honesty) ───────────────────────
assert.ok(hits(overclaims("Secures every privileged effect."), /every/), "flags the \"every privileged effect\" coverage overclaim");
assert.ok(overclaims("Guaranteed to work.").length >= 1, "flags 'guaranteed'");
assert.equal(overclaims("No ambient authority required.").length, 0, "scoped copy → no overclaim");
assert.equal(overclaims("doing something you never asked for").length, 0, "ordinary 'never' (no coverage term) is not an overclaim");
assert.equal(overclaims("never the credential behind it").length, 0, "ordinary 'never' (no coverage term) is not an overclaim");

// ── prose: proofread ("was this proof read?") ───────────────────────────────────
assert.ok(hits(proofread("the the door"), /doubled word/), "catches doubled word");
assert.ok(hits(proofread("drawn at the door,not the process"), /after comma/), "catches missing space after comma");
assert.ok(hits(proofread("Bounded authority !"), /space before/), "catches space before punctuation");
assert.ok(hits(proofread("It’s a \"gem\""), /mixed/), "catches mixed straight + curly quotes");
assert.equal(proofread("A clean, well-written line.").length, 0, "clean copy → no proofread flags");
assert.equal(spellCheck("It isn't broken and we're fine").length, 0, "contractions aren't misspellings");

// ── prose: readability ("why am I reading this?") ───────────────────────────────
assert.ok(hits(readability(("word ".repeat(30)).trim(), "body"), /long sentence/), "catches over-long sentence");
assert.equal(readability("Authority drawn at the door.", "body").length, 0, "short, plain copy → no readability flag");

// ── corpus-level repetition (verb variety + phrase reuse) ───────────────────────
const verbCat = {
  b1: { type: "body", value: "Built static-analysis gating into the PR pipeline." },
  b2: { type: "body", value: "Built a flexible dashboard framework." },
  b3: { type: "body", value: "Built a content pipeline and Airtable schema." },
  b4: { type: "body", value: "Led a design system rollout." },
};
assert.ok(verbVariety(verbCat).some((f) => /"built" opens 3/.test(f.msg)), "verbVariety flags a repeated opening verb");
assert.equal(verbVariety(verbCat).length, 1, "only the over-used opener flags; a 1x verb ('Led') does not");
assert.equal(verbVariety({ x: { type: "body", value: "The boundary an agent acts through." } }).length, 0, "non-verb openers (the/a/I) are skipped");
const phraseCat = {
  p1: { type: "body", value: "the contract and validation layer behind purchasing" },
  p2: { type: "body", value: "I built the contract and validation layer at Aura" },
  p3: { type: "body", value: "a contract and validation layer, drift-gated in CI" },
};
assert.ok(phraseReuse(phraseCat).some((f) => /contract and validation layer/.test(f.msg)), "phraseReuse flags a 4-gram repeated 3x");
assert.ok(phraseReuse(phraseCat).every((f) => f.level === "suggestion"), "repetition is report-only (suggestion-tier)");
assert.equal(phraseReuse({ a: { type: "body", value: "unique words here now" }, b: { type: "body", value: "all different content today" } }).length, 0, "no repeated phrase → no findings");

// ── voice-safe levels (downstream note: intentional em-dash voice must not gate) ─
assert.equal(aiIsms("It isn't a process — it's a door.").find((f) => /antithesis/.test(f.msg)).level, "suggestion", "em-dash antithesis is suggestion, not warn");
assert.equal(aiIsms("Built it — shipped it — loved it — done.").find((f) => /em-dash/.test(f.msg)).level, "suggestion", "em-dash cadence is suggestion, not warn");

// ── optional Vale provider (opt-in via AUDIT_VALE) ──────────────────────────────
assert.equal(valeEnabled(), false, "vale provider is off unless AUDIT_VALE is set");
assert.deepEqual(valeLint("anything"), [], "vale provider is a no-op when off / vale absent");

// ── optional textlint provider (opt-in via AUDIT_TEXTLINT) ──────────────────────
assert.equal(textlintEnabled(), false, "textlint provider is off unless AUDIT_TEXTLINT is set");
assert.deepEqual(await textlintLint("anything"), [], "textlint provider is a no-op when off");

// ── registry-aware drift check (issue #22, Direction 2) ─────────────────────────
// Vocab is built from the projected MCP tool schema (#27) — { name, inputSchema } — not Zod internals.
const minToolset = [{ name: "audit", inputSchema: { properties: { catalog: {}, store: { enum: ["fs", "cas", "socket"] } } } }];
const minVocab = vocabFromToolset(minToolset);
assert.equal(registryDrift("Clean headline copy.", "headline", minVocab).length, 0, "no flag refs → no drift findings");
assert.equal(registryDrift("Run `string-audit audit` to check.", "body", minVocab).length, 0, "known bin+verb pair → no drift");
assert.ok(registryDrift("Run `string-audit analyze` to scan.", "body", minVocab).some((f) => f.level === "error" && /analyze/.test(f.msg)), "unknown verb → error");
assert.ok(registryDrift("Pass --store for the backend.", "body", minVocab).length === 0, "known --flag → no drift");
assert.ok(registryDrift("Pass --backend for storage.", "body", minVocab).some((f) => f.level === "error" && /backend/.test(f.msg)), "unknown --flag → error");
assert.ok(registryDrift("Use STORE=redis for the backend.", "body", minVocab).some((f) => f.level === "error" && /redis/.test(f.msg)), "invalid enum value → error");
assert.ok(registryDrift("Use STORE=socket for the backend.", "body", minVocab).length === 0, "valid enum value → no drift");
assert.equal(registryDrift("Run `string-audit audit` now.", "cta", minVocab).length, 0, "cta type is skipped (not tool-doc copy)");
assert.equal(registryDrift(null, "body", null).length, 0, "no vocab → graceful no-op");

// #27 — vocab from the REAL projected registry (not Zod internals): a verbspec/zod bump
// that breaks the MCP projection fails HERE, instead of silently false-positiving valid flags.
const realVocab = vocabFromToolset(Object.values(registry).map((vb) => toMcpTool(vb)));
assert.ok(realVocab.flags.has("catalog") && realVocab.flags.has("store"), "real registry projects its flags");
assert.ok(realVocab.verbIds.has("audit") && realVocab.verbIds.has("extract"), "real registry projects its verb ids");
assert.equal(registryDrift("Pass --catalog and --store to audit.", "body", realVocab).length, 0, "valid registry flags never false-positive");
assert.equal(registryDrift("Pass --catalog now.", "body", vocabFromToolset([])).length, 0, "degraded vocab (empty projection) no-ops — no false errors");

console.log("✓ prose checks verified — { level, msg } + ai-isms + overclaims + proofread + readability + vale gate + registry-drift");

// ── verbspec surfaces: audit + extract as VerbSpecs → CLI + MCP (verbs.mjs) ──────
const toolset = toMcpToolset(registry);
assert.deepEqual(toolset.map((t) => t.name).sort(), ["audit", "concept-drift", "extract", "scan"], "registry projects audit + extract + scan + concept-drift to the MCP toolset");
assert.ok(/** @type {any} */ (toMcpTool(extractVerb).inputSchema).required.includes("file"), "extract MCP tool requires the file argument");
assert.ok(!toMcpTool(auditVerb).inputSchema.required, "audit MCP tool has no required args (all env-defaulted flags)");

// CLI projection: parseArgs maps the file positional + flags, validated by the Zod input.
const exInput = parseArgs(extractVerb, ["samples/page.html", "--catalog", "vendor/brand/content/strings.json"]);
assert.equal(exInput.file, "samples/page.html", "file positional parsed");
assert.equal(exInput.catalog, "vendor/brand/content/strings.json", "--catalog flag parsed");

// extract.run is a pure read → structured `output` (the shape MCP/agents consume); the CLI
// view is just render(output).
const ex = await extractVerb.run({ file: "samples/page.html" }); // run may be sync or async per the VerbSpec type
assert.equal(ex.file, "page.html");
assert.ok(ex.coverage >= 0 && ex.coverage <= 100, "coverage is a percent");
assert.ok(ex.uncovered.every((u) => u.symbol.startsWith("surface.")), "each uncovered string carries a proposed symbol");
assert.ok(Array.isArray(ex.unused), "unused catalog symbols listed");

// extractor: --emit projects every surface string to a DTCG token (bootstrap a catalog)
assert.equal(Object.keys(ex.tokens).length, ex.surface, "one token per surface string");
assert.ok(Object.values(ex.tokens).every((t) => t["$value"] && t["$type"] && t["$description"]), "tokens are DTCG { $value, $type, $description }");
assert.ok(Object.keys(ex.tokens).some((k) => k.startsWith("surface.")), "uncovered strings get a proposed surface.* key");
assert.ok("tagline" in ex.tokens, "a covered string reuses its catalog symbol (tagline), not a proposed key");
// two strings sharing their first four slug words must both survive --emit
const slugDir = mkdtempSync(join(tmpdir(), "string-audit-slug-"));
writeFileSync(join(slugDir, "page.html"), "<p>Bounded authority for AI agents in production</p><p>Bounded authority for AI agents at the edge</p>");
writeFileSync(join(slugDir, "catalog.json"), "{}");
const exSlug = await extractVerb.run({ file: join(slugDir, "page.html"), catalog: join(slugDir, "catalog.json") });
rmSync(slugDir, { recursive: true, force: true });
assert.equal(Object.keys(exSlug.tokens).length, 2, "colliding slugs get distinct keys, neither string is dropped");
assert.equal(new Set(exSlug.uncovered.map((u) => u.symbol)).size, 2, "the proposed symbols match the emitted keys");

// scan: lift hardcoded static strings from source → Zod-typed keepers (shared types.mjs)
const sc = await scanVerb.run({ dir: "." });
assert.ok(sc.files > 0 && sc.literals > 0, "scan walks source + finds string literals");
assert.ok(sc.keepers.length > 0 && sc.keepers.length < sc.literals, "keepers are a subset (copy, not every literal)");
assert.ok(sc.keepers.every((k) => k.type && typeof k.valid === "boolean"), "each keeper is typed + Zod-validated");

// types.mjs: the per-type Zod contracts — the single source `audit` and `scan` both use
assert.deepEqual(typeFindings("headline", "The boundary an agent acts through"), [], "a clean headline passes its contract");
assert.ok(typeFindings("headline", "x".repeat(80)).includes("too long for a headline (>65)"), "an over-long headline fails its contract");
assert.ok(typeFindings("cta", "Learn more about everything here").includes("doesn't open with an action verb"), "a non-action-verb cta fails its contract");
assert.equal(claimFindings("Rated 4.8 stars by 12,000 customers.", []).length, 1, "an ungrounded stat is flagged");
assert.equal(claimFindings("Rated 4.8 stars.", ["4.8 stars"]).length, 0, "a grounded stat passes");
assert.deepEqual(claimFindings("Trusted by 10,000 customers running agents", ["agents"]),
  ['UNGROUNDED stat "10,000 customers" — not in the grounding source; flag, never ship/rewrite as fact'],
  "a made-up number is flagged even when the claim also names a grounded word");
assert.equal(ungroundedStat("Rated 4.8 stars by 12,000 customers.", ["4.8 stars"]), "12,000 customers",
  "every stat in a claim must be grounded, not only the first");
assert.equal(ungroundedStat("4 stars from 14 reviews", ["14 reviews"]), "4 stars",
  "a number is not grounded by a longer number that contains it (4 in 14)");
assert.equal(ungroundedStat("10,000 customers and 110,000 reviews", ["110,000 reviews"]), "10,000 customers",
  "a number is not grounded by a longer number that contains it (10,000 in 110,000)");
assert.match(claimFindings("Cuts cost by 50% today", [])[0] ?? "", /^UNGROUNDED stat "50%"/, "a percent is read as a stat");
assert.equal(inferType("We are 100% sure"), "claim", "\"100%\" types a string as a claim");
assert.equal(ungroundedStat("Since 2019, 30 days free", ["30 days"]), null,
  "an unrelated number right before a grounded stat (a year before a count) is not read as part of it");
assert.equal(claimFindings("Since 2019, 30 days free", ["30 days"]).length, 0,
  "a claim grounded by its own stat passes even with an unrelated number earlier in the sentence");
assert.equal(ungroundedStat("We serve 2,000, customers happily", ["2,000"]), null,
  "a comma after the number is not read as part of it");
assert.equal(ungroundedStat("We serve 2,000. Customers are happy", ["2,000"]), null,
  "a full stop after the number is not read as part of it");
assert.equal(ungroundedStat("We serve 2,000, customers happily", ["12,000"]), "2,000, customers",
  "a number followed by a comma still needs its own grounding");

// ── grounding.mjs: namespacing + word-boundary matching (content-catalog#14) ────
// The hole: one flat org-wide union meant any repo's vocabulary grounded every repo's
// claims, so a fabricated claim passed on a bare noun an unrelated repo contributed.
const BRAND_VOCAB = ["agent", "door", "process", "bounded", "capability security"];
const SITE_FACTS = ["broker daemon", "never holds the credential", "in-toto", "slsa"];
const NS = { brand: BRAND_VOCAB, site: SITE_FACTS };

// word-boundary, not substring — the whole point of the hardening
assert.ok(matchesTerm("The agent holds nothing", "agent"), "a whole-word term matches");
assert.ok(!matchesTerm("agentic tooling reshapes management", "agent"), "\"agent\" must not match \"agentic\"/\"management\"");
assert.ok(!matchesTerm("the doorway is open", "door"), "\"door\" must not match \"doorway\"");
assert.ok(!matchesTerm("processed containers", "process"), "\"process\" must not match \"processed\"");
assert.ok(matchesTerm("verifiable in-toto / SLSA provenance", "in-toto"), "a hyphenated term still matches");
assert.ok(matchesTerm("Rated 4.8 stars.", "4.8 stars"), "a term ending in a digit-word still matches");
assert.ok(!matchesTerm("anything at all", ""), "an empty term grounds nothing");

// namespacing — a claim is groundable only by its OWN repo's terms
assert.deepEqual(termsFor("site.claim-broker", NS), SITE_FACTS, "a namespaced symbol resolves to its repo's terms");
assert.deepEqual(termsFor("brand.thesis", NS), BRAND_VOCAB, "each repo resolves to its own set");
assert.deepEqual(termsFor("unopted.claim-x", NS), [], "a repo that declared no grounding gets no terms — fail closed");
assert.deepEqual(termsFor("anything", BRAND_VOCAB), BRAND_VOCAB, "a flat source still grounds every symbol (single-repo callers)");
assert.equal(isNamespaced(NS), true, "an object source is namespaced");
assert.equal(isNamespaced(BRAND_VOCAB), false, "an array source is flat");

// repo names may contain dots — `bounded.tools` is a real repo in this org, so splitting
// the symbol on its FIRST dot would attribute it to a repo named "bounded"
assert.equal(repoFor("bounded.tools.tagline", { bounded: [], "bounded.tools": [] }), "bounded.tools",
  "the LONGEST declared repo prefix wins, so dotted repo names resolve correctly");
assert.equal(repoFor("site.claim-x", NS), "site", "a plain repo name resolves");
assert.equal(repoFor("nope.claim-x", NS), null, "an undeclared repo resolves to null");
assert.equal(repoFor("$provenance.x", { $provenance: [] }), null, "$-prefixed keys are metadata, never a repo");

// the exact defeat from the issue: fabricated claims grounded by another repo's vocabulary
const FABRICATED = "Our agent is provably unbreakable.";
assert.equal(isGrounded(FABRICATED, [...BRAND_VOCAB, ...SITE_FACTS]), true,
  "regression witness: the flat union grounded a fabricated claim on brand's bare noun");
assert.equal(isGrounded(FABRICATED, termsFor("site.claim-fake", NS)), false,
  "namespaced, site cannot ground a fabricated claim on brand's vocabulary");
assert.equal(isGrounded("The agent never holds the credential — a broker daemon does.", termsFor("site.claim-broker", NS)), true,
  "a genuinely-backed site claim still passes on site's own terms");
assert.deepEqual(groundedBy("The agent never holds the credential — a broker daemon does.", termsFor("site.claim-broker", NS)),
  ["broker daemon", "never holds the credential"], "groundedBy reports which terms backed the claim");

console.log("✓ grounding verified — per-repo namespacing + word-boundary matching (no cross-repo grounding)");

// concept-drift: per-message coverage vs the brand canon (string-level, tiered matching)
const cd = await conceptDriftVerb.run({ target: "samples/page.html" });
assert.ok(cd.canon > 0 && cd.surface > 0, "concept-drift reads canon + surface strings");
assert.ok(cd.coverage >= 0 && cd.coverage <= 100, "coverage is a percent of canon messages represented");
assert.equal(cd.messages.length, cd.canon, "one entry per canon message");
assert.ok(cd.messages.every((m) => typeof m.represented === "boolean" && typeof m.score === "number"), "each canon message reports a best match + represented flag");
assert.ok(/token overlap|embeddings/.test(cd.mode), "reports the active match tier (graceful fallback)");

// audit-gate: a catalog that yields no symbols checked nothing, so --strict must not pass it
const gateDir = mkdtempSync(join(tmpdir(), "audit-gate-"));
try {
  const gate = (/** @type {object} */ catalog, /** @type {string[]} */ ...flags) => {
    const path = join(gateDir, "catalog.json");
    writeFileSync(path, JSON.stringify(catalog));
    return spawnSync(process.execPath, ["audit-gate.mjs", ...flags], {
      encoding: "utf8",
      env: { ...process.env, CATALOG: path, GROUNDING: "", ATTESTED: "" },
    }).status;
  };
  const token = { $type: "name", $value: "String Audit" };
  const empty = { site: { $description: "a group with no tokens" } };
  assert.equal(gate({ title: token }, "--strict"), 0, "a flat catalog passes --strict");
  assert.equal(gate(empty), 0, "without --strict the gate only reports");
  assert.equal(gate(empty, "--strict"), 1, "a catalog with no symbols fails --strict");

  // a token in a group is copy like any other: it is audited, under a dotted name
  const ungrounded = { $type: "claim", $value: "The agent holds nothing." };
  assert.equal(gate({ title: token, thesis: ungrounded }, "--strict"), 1, "an ungrounded claim fails --strict");
  assert.equal(gate({ title: token, site: { page: { thesis: ungrounded } } }, "--strict"), 1, "an ungrounded claim in a group fails --strict");
  const path = join(gateDir, "groups.json");
  writeFileSync(path, JSON.stringify({ title: token, site: { $description: "a group", page: { button: { $value: "Go" } }, lead: { value: "Hi" } } }));
  assert.deepEqual(loadCatalog(path), {
    title: { type: "name", value: "String Audit" },
    "site.page.button": { type: "cta", value: "Go" },
    "site.lead": { type: "body", value: "Hi" },
  }, "groups flatten to dotted symbols");
  writeFileSync(path, JSON.stringify({ "site.lead": token, site: { lead: token } }));
  assert.throws(() => loadCatalog(path), /site\.lead/, "two tokens with one name are refused, not merged");
} finally {
  rmSync(gateDir, { recursive: true, force: true });
}

console.log("✓ audit gate verified — --strict fails on a catalog with no symbols");

console.log("✓ verbspec surfaces verified — audit/extract/scan/concept-drift VerbSpecs → CLI + MCP + structured output + shared Zod type contracts");
