# Weekly Report Claim Evaluation Pilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a read-only offline pilot that evaluates the weekly report's lead and observation/trend paragraphs for mechanism misgrouping and unsupported trends, one structural unit at a time.

**Architecture:** A deterministic extractor selects only the approved Markdown sections. A separate evidence index maps stable draft-field IDs to verified draft text and original Evidence Card sources. A per-unit model evaluator validates source-bound findings, retains completed units when another fails, and a new offline runner compares four historical reports without changing publication state.

**Tech Stack:** Node.js >=20.18.1, ESM, built-in `node:test`, existing `callWeeklyReportAgentModel`, JSON Trace artifacts.

**Spec:** `docs/superpowers/specs/2026-11-03-weekly-report-claim-evaluation-design.md`; the broader target remains `WEEKLY_REPORT_AGENT_LOOP_DEV.md` section 9.15.

## Global Constraints

- Work in the current `main` checkout as the user requested; preserve all existing untracked `outputs/` files.
- Pilot scope is only `## 报告导读` and `## 本周研究观察` / `## 本周趋势判断`; do not silently evaluate or claim coverage for title, description, reading order, or per-paper body.
- Only `mechanism_misgrouping` and `unsupported_trend` are pilot issue types. The five comparison dimensions are optional evidence lenses, not five gates.
- Prompt rules must not include a historical baseline paper ID, target quote, or case-specific example; otherwise the replay is diagnostic only, not an unbiased check.
- The pilot is offline and nonblocking; do not change the running job, published Markdown, Trace, administrator UI, or existing whole-report evaluator.
- Reuse the current 40,000-character Markdown and 30,000-character paper-artifact input limits; fail explicitly above 20 units or 8,000 characters per unit, never truncate and call it complete.
- An invalid or unavailable unit remains `incomplete`; valid findings from other units survive. `completed` means pilot coverage only, never full section-9.15 acceptance.
- Real replay must run four specified historical traces twice and report detections, false positives, incomplete units, model calls, and elapsed time. It must write only a new exclusive-create diagnostic file, without API keys.

---

## File Structure

- Create `weekly-report/final-report-claim-units.js`: parse approved Markdown sections into stable, line-numbered units.
- Create `weekly-report/final-report-claim-evidence.js`: construct draft-field IDs and resolve their same-paper Evidence Card sources.
- Create `weekly-report/final-report-claim-evaluator.js`: one-unit prompt, model call, source-bound response validation, one local response repair, and aggregate status.
- Create `weekly-report/final-report-claim-baseline.js`: pilot labels in the target sections and a comparison function.
- Create `scripts/run-final-report-claim-evaluation-offline.mjs`: read-only four-trace replay and exclusive diagnostic output.
- Create focused `test/weekly-report-final-report-claim-*.test.js` files. Do not modify the legacy evaluator or its runner.

### Task 1: Extract only the approved final-Markdown units

**Files:**
- Create: `weekly-report/final-report-claim-units.js`
- Test: `test/weekly-report-final-report-claim-units.test.js`

**Interfaces:**
- Consumes: the exact assembled Markdown string.
- Produces: `extractFinalReportClaimUnits(markdown)` returning `{ status: "ready", units }` or `{ status: "incomplete", reason, detail, units: [] }`.
- Unit: `{ unitId, section: "lead" | "observation" | "trend", lineStart, lineEnd, text }`; `unitId` includes a SHA-256 digest of the exact Markdown and `lineStart`.

- [ ] **Step 1: Write failing structural tests.** Use a synthetic document with YAML front matter, title, two lead paragraphs, one observation block, one trend block, a per-paper section and reading order. Assert only the four target units appear, the observation heading and boundary remain in its text, the trend heading containing `趋成熟` remains visible, and `lineStart` points to the original Markdown. Assert a changed Markdown produces different `unitId`; missing target sections, 21 units, and a >8,000-character unit return `incomplete`.

```js
const result = extractFinalReportClaimUnits("---\ntitle: x\n---\n# x\n## 报告导读\n两篇论文方法不同。\n## 本周趋势判断\n- **趋势 1｜无标签异常检测趋成熟**\n  - 变化：两条工作对象不同。\n  - 适用边界：只在受控任务验证。\n## 本周必读\n### 1. Paper\n正文");
assert.deepEqual(result.units.map((unit) => unit.section), ["lead", "trend"]);
assert.match(result.units[1].text, /无标签异常检测趋成熟/u);
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-units.test.js`; verify the missing export causes the expected failure.**
- [ ] **Step 3: Implement a line-oriented section parser.** Split with `/\r?\n/u`, ignore front matter, enter only exact `##` target headings, flush a lead unit on blank lines or the next heading, flush an observation/trend unit on the next observation/trend title or `##` heading. Keep original lines and line positions; do not keyword-filter prose. Check existing input budgets, 20 units, and 8,000 characters per unit before returning `ready`.

```js
const digest = createHash("sha256").update(markdown).digest("hex").slice(0, 12);
const unitId = `${digest}:${lineStart}`;
return { status: "ready", units };
```

- [ ] **Step 4: Run the focused test and `git diff --check`; confirm green.**
- [ ] **Step 5: Commit only the extractor and its test.**

```powershell
git add -- weekly-report/final-report-claim-units.js test/weekly-report-final-report-claim-units.test.js
git commit -m "feat: extract weekly report claim units"
```

### Task 2: Build stable, traceable evidence IDs

**Files:**
- Create: `weekly-report/final-report-claim-evidence.js`
- Test: `test/weekly-report-final-report-claim-evidence.test.js`

**Interfaces:**
- Consumes: a `ready` result from `buildFinalReportEvaluationInput`, matching raw `paperDrafts`, and `evidenceArtifacts.succeeded` from the same Trace.
- Produces: `buildFinalReportClaimEvidence({ input, paperDrafts, evidenceEntries }) -> { status: "ready", items, byId } | { status: "incomplete", reason, detail }`.
- Each item is `{ evidenceId, paperId, fieldPath, text, evidenceRefs, sources }`; `sources` contain `{ sourceId, section, excerpt }` resolved from the matching Evidence Card. `byId` is a `Map` used only in memory; diagnostic output serializes `items`, not the map.

- [ ] **Step 1: Write failing evidence tests.** Cover `methodFramework` and `limitationsAndConstraints[0]`, a valid `method:0` source, a source from a different paper, an unknown source index, and an unused draft field without sources. Assert unknown or foreign cited IDs cannot be resolved as valid evidence, while an unused missing source does not fail the whole index.

```js
const index = buildFinalReportClaimEvidence({ input, paperDrafts, evidenceEntries });
assert.equal(index.status, "ready");
assert.equal(index.byId.get("2610.34965:methodFramework").sources[0].sourceId, "2610.34965:S3:U000");
assert.equal(index.byId.get("2610.34965:methodFramework").text, "批评与提案分离。");
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-evidence.test.js`; verify RED.**
- [ ] **Step 3: Implement the index.** Recheck raw draft order against `input.paperIds`. Generate IDs for `researchProblem`, `methodFramework`, `experimentsAndResults`, every `limitationsAndConstraints[index]`, `readingValue.whyWorthReading`, and `readingValue.evidenceBoundary`. Parse each draft `evidenceRefs` entry as `<Evidence Card field>:<source index>`; lookup `evidenceCard[field].sources[index]` on the same paper and reject a foreign `sourceId`. Preserve an item's missing-source marker until it is cited, rather than failing unrelated clean units.

```js
const [sourceField, sourceIndex] = reference.split(":");
const source = evidenceCard?.[sourceField]?.sources?.[Number(sourceIndex)];
const validSource = source?.sourceId?.startsWith(`${paperId}:`);
```

- [ ] **Step 4: Run the focused test and `git diff --check`; confirm green.**
- [ ] **Step 5: Commit only this task's files.**

```powershell
git add -- weekly-report/final-report-claim-evidence.js test/weekly-report-final-report-claim-evidence.test.js
git commit -m "feat: index claim evaluation evidence"
```

### Task 3: Evaluate units independently and preserve partial findings

**Files:**
- Create: `weekly-report/final-report-claim-evaluator.js`
- Test: `test/weekly-report-final-report-claim-evaluator.test.js`

**Interfaces:**
- Consumes: `ready` input, units from Task 1, evidence index from Task 2, injected `callModel(prompt, { role, attemptType, signal })`.
- Produces: `evaluateFinalReportClaimUnits({ input, units, evidenceIndex, callModel, signal }) -> { status: "completed" | "incomplete", units: unitResults, findings, failedUnits, calls, durationMs }`.
- Model response: `{ unitId, verdict: "not_cross_paper" | "no_target_issue" | "finding" | "needs_review", findings: [{ issueType, level, quote, paperIds, evidenceIds, reason, suggestedEdit }] }`.

- [ ] **Step 1: Write failing per-unit behavior tests.** One unit returns `not_cross_paper`; another returns an exact, source-bound `mechanism_misgrouping`; a third throws. Assert the aggregate is `incomplete`, retains the valid finding, identifies only the failed unit, and does not rerun earlier units. Assert unknown IDs, foreign paper IDs, a quote outside the unit, and a cited evidence item without a valid original source trigger one local response repair and never become confirmed findings. Assert `no_target_issue` does not mean whole-report pass.

```js
const result = await evaluateFinalReportClaimUnits({ input, units, evidenceIndex, callModel });
assert.equal(result.status, "incomplete");
assert.equal(result.findings.length, 1);
assert.deepEqual(result.failedUnits.map((unit) => unit.unitId), [units[2].unitId]);
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-evaluator.test.js`; verify RED.**
- [ ] **Step 3: Implement prompt and response validator.** Send one unit and a bounded evidence table containing only IDs, paper IDs, field paths and draft text; do not send or ask the model to copy long original-source excerpts. Ask only the two pilot issue types; the five dimensions are optional reasoning aids. For `finding`/`needs_review`, require an exact quote substring on a line inside the unit, selected paper IDs, a valid evidence ID for each cited paper, Chinese reason, and local edit suggestion. Resolve excerpt, original source, and final Markdown line number on the server. Reject unsupported `confirmed_mismatch`; never silently downgrade a validation error to clean. For `not_cross_paper` and `no_target_issue`, require an empty `findings` array.

```js
const promptEvidence = evidenceIndex.items.map(({ evidenceId, paperId, fieldPath, text }) => ({
  evidenceId, paperId, fieldPath, text
}));
const evidence = item.evidenceIds.map((id) => evidenceIndex.byId.get(id));
if (evidence.some((entry) => !entry || !entry.sources.length)) {
  return { valid: false, reason: "引用的证据编号不存在或缺少原文来源。" };
}
```

- [ ] **Step 4: Implement the sequential loop and targeted repair.** Call each unit once; if its response is invalid, call that unit once more with the specific field-level error. Record both durations. On final failure, append only that unit to `failedUnits`, continue to the next; propagate `AbortError` without marking it complete. A model/network failure for one unit must not discard earlier findings.

```js
for (const unit of units) {
  const first = await evaluateOneUnit(unit, "initial");
  const result = first.valid ? first : await evaluateOneUnit(unit, "response_repair", first.reason);
  if (result.valid) unitResults.push(result.value);
  else failedUnits.push({ unitId: unit.unitId, reason: result.reason, lineStart: unit.lineStart });
}
```

- [ ] **Step 5: Run the focused test and `git diff --check`; confirm green.**
- [ ] **Step 6: Commit only this task's files.**

```powershell
git add -- weekly-report/final-report-claim-evaluator.js test/weekly-report-final-report-claim-evaluator.test.js
git commit -m "feat: evaluate weekly report claims independently"
```

### Task 4: Replay four traces and compare the focused baseline

**Files:**
- Create: `weekly-report/final-report-claim-baseline.js`
- Create: `scripts/run-final-report-claim-evaluation-offline.mjs`
- Test: `test/weekly-report-final-report-claim-baseline.test.js`
- Test: `test/weekly-report-final-report-claim-offline.test.js`

**Interfaces:**
- Consumes: Tasks 1–3 and `assembled-report.json`, `selection-artifacts.json`, `paper-drafts.json`, `evidence-artifacts.json` from each trace.
- Produces: `compareFinalReportClaimPilot({ traceId, unitResults, findings }) -> { detected, missed, falseConfirmed, borderline, unassessed }` and `runOfflineFinalReportClaimPilot({ traceRoot, traceIds, rounds, callModel, outputPath }) -> diagnostic`.

- [ ] **Step 1: Write failing baseline tests.** Positive labels: October week-5 red-team paper misgrouped as an execution gate, October week-2 `无标签异常检测趋成熟`. Borderline labels: October week-3 `同一机制思路`, September week-4 cross-domain grouping. For each report select a supported phrase inside the lead/observation/trend section as a negative control. A label whose unit is `incomplete` goes to `unassessed`, not `missed`; a clean completed unit lacking a target finding goes to `missed`.

```js
const comparison = compareFinalReportClaimPilot({ traceId, unitResults, findings });
assert.deepEqual(comparison.detected, ["red_team_misgrouped_as_gate"]);
assert.deepEqual(comparison.falseConfirmed, []);
```

- [ ] **Step 2: Write failing runner tests.** Use temporary fixture traces and a deterministic `callModel`. Assert two independent rounds, preservation of a valid finding alongside an incomplete unit, `artifact_version_unverified` for traces with repair/admin-retry artifacts, and exclusive output creation. Assert no write to historical trace directories or existing published Markdown.

```js
let requests = 0;
const result = await runOfflineFinalReportClaimPilot({
  traceRoot: fixtureRoot, traceIds: ["fixture-trace"], rounds: 2,
  callModel: async (prompt) => {
    requests += 1;
    const unitId = JSON.parse(prompt).unit.unitId;
    return requests <= 2
      ? JSON.stringify({ unitId: "wrong-unit", verdict: "no_target_issue", findings: [] })
      : JSON.stringify({ unitId, verdict: "no_target_issue", findings: [] });
  },
  outputPath: diagnosticPath
});
assert.equal(result.reports[0].rounds.length, 2);
assert.equal(result.reports[0].rounds[0].status, "incomplete");
```

- [ ] **Step 3: Run `node --test test/weekly-report-final-report-claim-baseline.test.js test/weekly-report-final-report-claim-offline.test.js`; verify RED.**
- [ ] **Step 4: Implement labels and runner.** Reuse the trace loading safeguards from `scripts/run-final-report-evaluation-offline.mjs` without changing it. Build the existing identity-checked input, extract units, build evidence index, run the per-unit evaluator, and run `findFinalReportPresentationDefects(input)` independently. Compare only validated findings with exact target quote fragments and expected paper IDs. Write `outputs/final-report-claim-pilot-<timestamp>-<uuid>.json` with `{ flag: "wx" }`; print per-report counts and call time, never credentials or unvalidated raw responses.

```js
const [assembled, selection, drafts, evidence] = await Promise.all([
  readJson(join(directory, "assembled-report.json")),
  readJson(join(directory, "selection-artifacts.json")),
  readJson(join(directory, "paper-drafts.json")),
  readJson(join(directory, "evidence-artifacts.json"))
]);
```

- [ ] **Step 5: Run the focused tests, `npm run check`, and `git diff --check`; confirm green.**
- [ ] **Step 6: Commit only Task 4 code and tests; the implementation plan was committed before execution.**

```powershell
git add -- weekly-report/final-report-claim-baseline.js scripts/run-final-report-claim-evaluation-offline.mjs test/weekly-report-final-report-claim-baseline.test.js test/weekly-report-final-report-claim-offline.test.js
git commit -m "feat: replay focused claim evaluation pilot"
```

### Task 5: Run the real offline pilot and report its limits

**Files:** No source changes unless a reproduced failure first gets a failing test in the relevant Task 1–4 test file.

- [ ] **Step 1: Run four historical reports twice with the configured model, using a newly named output file.** Do not print or save the API key in diagnostics. If the key is unavailable, report the real replay as unverified; do not substitute stub success.
- [ ] **Step 2: Inspect each labeled positive, target-section negative control, incomplete unit, and source link.** Record counts by issue type, model calls, repair attempts, and durations. A pilot `completed` does not imply full 9.15 acceptance.
- [ ] **Step 3: If any unexpected failure occurs, reproduce it in a focused test before changing code; rerun `npm run check` after the fix.** Keep generated diagnostic files untracked and preserve pre-existing outputs.
- [ ] **Step 4: Report the measured pilot result and whether a further iteration is warranted.** Do not integrate the live publishing pipeline on the basis of this pilot alone.

## Self-Review Checklist

- [x] Every spec section maps to a task above; no title/description/reading-order coverage is claimed.
- [x] All exported names and response fields match between tasks and tests.
- [x] No placeholder steps, unspecified error handling, or direct source edits before a RED test.
- [x] The runner is read-only with exclusive diagnostics; real replay is distinguished from test stubs.
