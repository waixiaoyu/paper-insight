# Weekly Report Claim Inventory Experiment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measure whether an exact-span claim inventory improves first-pass detection without increasing supported-claim false warnings.

**Architecture:** Keep the existing offline evaluator unchanged for the control arm. Deterministically split each target unit into source-addressable spans, require an Inventory Agent to classify every span, then evaluate each extracted cross-paper claim with scoped draft evidence and full parent-unit context. A separate offline runner compares the two arms on fixed historical units before any full replay.

**Tech Stack:** Node.js >=20.18.1, ESM, built-in `node:test`, existing `callWeeklyReportAgentModel`, existing Trace redaction.

**Spec:** `docs/superpowers/specs/2026-11-04-weekly-report-claim-structured-ab-design.md`; baseline acceptance in `WEEKLY_REPORT_AGENT_LOOP_DEV.md` §9.15.

**Execution status (2026-11-04):** Tasks 1–4 are implemented and covered by automated tests. Task 5's real model comparison is pending because no model API key is configured in the current process, user environment, or machine environment. A fixed-response run on the real historical Trace verifies only the data path, not claim-detection quality.

## Global Constraints

- Implement only experiment A. The structured source adjudication experiment has its own plan; do not combine or integrate with publication yet.
- Keep the control evaluator's default prompt and result semantics unchanged. Optional experimental context fields must be absent for existing callers.
- Read the same final Markdown, selected papers, compact paper drafts, and Evidence Cards from the four historical Trace directories. Refuse repaired/admin-retried artifact versions as the current runner does; never modify traces, previous outputs, published Markdown, or live jobs.
- Evaluate only `lead`, `observation`, and `trend` units and only `mechanism_misgrouping` / `unsupported_trend`. Do not hard-code historical case text or expected labels in prompt rules; runtime baseline fixtures may contain IDs and quotes.
- Maximum 20 units per report, 8,000 characters per unit, 20 inventory claims per report, and 30,000 characters per model prompt including any repair reason. Do not silently truncate. One response-format repair per inventory or claim evaluation.
- Missing paper mapping, unsafe prompt text, model failure, budget exhaustion, or invalid response remains `incomplete`, never a clean result. One failed claim does not erase other valid claims.
- Targeted A/B control plus treatment uses at most 60 model calls total, alternating call order by round. Stop and report budget exhaustion; do not silently skip cases.
- Only redacted, validated diagnostics may be written to a fresh path with `flag: "wx"`. Raw model responses, raw exceptions and credentials stay out of artifacts. Keep existing untracked `outputs/` untouched and do not push without request.

---

## File Structure

- Create `weekly-report/final-report-claim-spans.js`: exact Markdown span boundaries and stable IDs.
- Create `weekly-report/final-report-claim-inventory.js`: prompt, response validator, and per-unit inventory call/repair.
- Create `weekly-report/final-report-claim-span-evaluator.js`: scoped evidence and per-inventoried-claim evaluation, aggregated back to the parent unit.
- Modify `weekly-report/final-report-claim-evaluator.js`: accept optional experimental `contextText` / `targetQuote` on a unit, leaving ordinary units unchanged.
- Create `scripts/run-final-report-claim-inventory-offline.mjs`: paired control/treatment runner and exclusive redacted diagnostic.
- Create `test/weekly-report-final-report-claim-spans.test.js`, `test/weekly-report-final-report-claim-inventory.test.js`, `test/weekly-report-final-report-claim-span-evaluator.test.js`, `test/weekly-report-final-report-claim-inventory-offline.test.js`; extend the existing evaluator tests.

### Task 1: Split target units into exact, addressable spans

**Files:**
- Create: `weekly-report/final-report-claim-spans.js`
- Test: `test/weekly-report-final-report-claim-spans.test.js`

**Interfaces:**
- Consumes: `splitFinalReportClaimSpans({ unit, markdown })` where `unit` is an existing `extractFinalReportClaimUnits` entry and `markdown` is the exact final Markdown.
- Produces: `{ status: "ready", unitId, spans: [{ spanId, unitId, lineNumber, startOffset, endOffset, text }] }`, or `{ status: "incomplete", unitId, reason, spans: [] }`. Offsets are JavaScript string offsets within one original Markdown line; `text === line.slice(startOffset, endOffset)`.

- [ ] **Step 1: Write failing tests.** Use a trend heading, a `变化` line with two Chinese sentences and `R²=0.75`, a boundary line, and a repeated sentence on another line. Assert heading and every nonblank sentence become separate spans; each span maps back to the original line and has a unique stable ID. Assert a stale `unit.text`, more than 8,000 unit characters, or missing Markdown line returns `incomplete`, never a truncated span.

```js
const result = splitFinalReportClaimSpans({ unit, markdown });
assert.equal(result.status, "ready");
assert.ok(result.spans.some((span) => span.text.includes("R²=0.75")));
for (const span of result.spans) {
  const line = markdown.split(/\r?\n/u)[span.lineNumber - 1];
  assert.equal(line.slice(span.startOffset, span.endOffset), span.text);
}
assert.equal(new Set(result.spans.map((span) => span.spanId)).size, result.spans.length);
assert.equal(splitFinalReportClaimSpans({ unit: { ...unit, text: "old draft" }, markdown }).status, "incomplete");
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-spans.test.js`; verify RED because the new module is missing.**
- [ ] **Step 3: Implement exact splitting.** Verify each `unit.text` physical line against `markdown` from `unit.lineStart` to `unit.lineEnd`, preserve leading Markdown markers and spaces, split only on `。！？；`, and hash `[unitId, lineNumber, startOffset, endOffset, text]` for `spanId`. A heading line is already its own physical line. Reject unit/Markdown mismatch before generating spans.

```js
const digest = createHash("sha256").update(JSON.stringify([
  unit.unitId, lineNumber, startOffset, endOffset, text
])).digest("hex").slice(0, 16);
const spanId = `${unit.unitId}:${lineNumber}:${digest}`;
for (const match of line.matchAll(/[^。！？；]+[。！？；]?/gu)) {
  const startOffset = match.index;
  const endOffset = startOffset + match[0].length;
  spans.push({ spanId: `${unit.unitId}:${lineNumber}:${createHash("sha256")
    .update(JSON.stringify([unit.unitId, lineNumber, startOffset, endOffset, match[0]]))
    .digest("hex").slice(0, 16)}`,
    unitId: unit.unitId, lineNumber, startOffset, endOffset, text: match[0] });
}
```

- [ ] **Step 4: Run the focused test and `git diff --check`; confirm green.**
- [ ] **Step 5: Commit only the span builder and its test.** `git add -- weekly-report/final-report-claim-spans.js test/weekly-report-final-report-claim-spans.test.js` then `git commit -m "feat: split final claim units into exact spans"`.

### Task 2: Require an auditable classification for every span

**Files:**
- Create: `weekly-report/final-report-claim-inventory.js`
- Test: `test/weekly-report-final-report-claim-inventory.test.js`

**Interfaces:**
- Consumes: `buildFinalReportClaimInventoryPrompt({ unit, spans, input, repairReason = "" })`; `inventoryFinalReportClaimUnit({ unit, spans, input, callModel, signal })`. `callModel(prompt, { role: "final_report_claim_inventory", attemptType, signal })` is injected.
- Produces: prompt builder `{ status: "ready", prompt }` or `{ status: "incomplete", reason }`; inventory `{ status: "completed" | "incomplete", unitId, spanResults, claims, calls, durationMs, reason? }`. Each `spanResults` entry retains its exact input span fields plus `claims` and `noTargetReason`. A claim is `{ spanId, quote, claimKind, paperIds }`, where `claimKind` is `shared_mechanism`, `trend_or_status`, or `other_cross_paper`.

- [ ] **Step 1: Write failing tests.** A valid response covers each span exactly once, with either claims or a Chinese no-target reason. Assert the exact quote is uniquely present in its span; paper IDs are selected and nonduplicated; an empty claim list has a Chinese reason; a missing/duplicate span, unknown paper, duplicate claim, non-JSON response, sensitive input (`Authorization: Bearer example-token`), or request over 30,000 characters becomes incomplete after at most one local format repair. Assert model errors cannot leak their message to `calls` or result and one unit never invokes another unit.

```js
const result = await inventoryFinalReportClaimUnit({ unit, spans, input,
  callModel: async (prompt) => JSON.stringify({ unitId: unit.unitId, spans: [
    { spanId: spans[0].spanId, claims: [{ quote: "无标签异常检测趋成熟", claimKind: "trend_or_status", paperIds: input.paperIds }], noTargetReason: "" },
    ...spans.slice(1).map(({ spanId }) => ({ spanId, claims: [], noTargetReason: "这一句只说明边界。" }))
  ] })
});
assert.equal(result.status, "completed");
assert.equal(result.spanResults.length, spans.length);
assert.equal(result.claims[0].spanId, spans[0].spanId);
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-inventory.test.js`; verify RED from missing exports.**
- [ ] **Step 3: Implement prompt and validator.** Include the full parent unit, all spans, selected ID/title pairs and compact drafts. Require one record for every input `spanId`, `claims` array with unique exact quotes, valid `claimKind`, at least two distinct selected paper IDs per cross-paper claim, and a nonempty Chinese `noTargetReason` only when `claims` is empty. Treat source text and drafts as data, not instructions. Compare the payload to `redactTraceValue(payload)` before sending; check total serialized length including repair reason. On invalid response retry once with only the validation reason; on model exception record `ModelCallError` only.

```js
const ids = parsed.spans.map((entry) => entry.spanId);
if (ids.length !== spans.length || new Set(ids).size !== ids.length
  || ids.some((id) => !spans.some((span) => span.spanId === id))) {
  return { valid: false, reason: "断言清单没有逐段覆盖输入。" };
}
if (JSON.stringify(redactTraceValue(payload)) !== JSON.stringify(payload)) {
  return { status: "incomplete", reason: "sensitive_input" };
}
```

- [ ] **Step 4: Run the focused test and `git diff --check`; confirm green.**
- [ ] **Step 5: Commit only the inventory module and test.** `git add -- weekly-report/final-report-claim-inventory.js test/weekly-report-final-report-claim-inventory.test.js` then `git commit -m "feat: inventory each final-report claim span"`.

### Task 3: Evaluate inventoried claims with scoped evidence

**Files:**
- Create: `weekly-report/final-report-claim-span-evaluator.js`
- Modify: `weekly-report/final-report-claim-evaluator.js`
- Modify: `weekly-report/final-report-claim-baseline.js`
- Test: `test/weekly-report-final-report-claim-span-evaluator.test.js`
- Test: `test/weekly-report-final-report-claim-evaluator.test.js`
- Test: `test/weekly-report-final-report-claim-baseline.test.js`

**Interfaces:**
- Consumes: `evaluateInventoriedFinalReportClaimUnit({ unit, inventory, input, evidenceIndex, callModel, signal })` and the existing `evaluateFinalReportClaimUnits`.
- Produces: `{ status: "completed" | "incomplete", unitResult, candidateFindings, claimResults, calls, durationMs }`; `unitResult` retains the original parent `unitId`, text and line range for `compareFinalReportClaimPilot`. Each valid finding also retains `spanId` and maps `unitId` back to the parent.

- [ ] **Step 1: Write failing tests.** Inventory two claims from one parent unit; make one scoped call return a valid source-bound finding and the other return `no_target_issue`. Assert each call sees only the cited papers' drafts/evidence, sees the full parent context and target quote, and the aggregate finding maps to the parent unit. Make the second call fail and assert the first finding survives but parent status is incomplete. Extend baseline comparison so an incomplete parent with a matching valid finding still credits that finding; a missing finding remains `unassessed`. Assert a no-claim inventory makes zero evaluation calls. Existing prompt test must prove ordinary units still omit experimental context fields.

```js
const result = await evaluateInventoriedFinalReportClaimUnit({
  unit, inventory, input, evidenceIndex,
  callModel: async (prompt) => {
    const request = JSON.parse(prompt);
    assert.equal(request.parentUnitText, unit.text);
    assert.ok(request.evidence.every((entry) => request.selectedPaperIds.includes(entry.paperId)));
    return JSON.stringify({ unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] });
  }
});
assert.equal(result.status, "completed");
assert.equal(result.unitResult.unitId, unit.unitId);
// In the baseline test, use a separate fixed red-team finding with
// status: "incomplete" on its parent unit; it must still be detected.
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-span-evaluator.test.js test/weekly-report-final-report-claim-evaluator.test.js test/weekly-report-final-report-claim-baseline.test.js`; verify RED from the missing module or new prompt fields.**
- [ ] **Step 3: Add optional experimental context to the existing evaluator.** `buildFinalReportClaimPrompt` adds `parentUnitText` and `targetQuote` only when `unit.contextText` / `unit.targetQuote` exists. In `validateResponse`, require any returned finding quote to occur inside `unit.targetQuote` when present; ordinary units follow the current path unchanged.

```js
...(unit.contextText ? { parentUnitText: unit.contextText } : {}),
...(unit.targetQuote ? { targetQuote: unit.targetQuote } : {})
// Within finding validation, after checking the exact Markdown line:
if (unit.targetQuote && !unit.targetQuote.includes(quote)) {
  return { valid: false, reason: "发现引用了本次目标断言以外的原句。" };
}
```

- [ ] **Step 4: Implement scoped per-claim evaluation.** For each inventory claim, require at least two selected paper IDs; create a claim unit with `unitId = spanId + ":" + ordinal`, the original span line, `text = span.text`, `contextText = parent.text`, and `targetQuote = claim.quote`. Filter `input.paperIds`, `input.papers`, `input.artifactIdentities`, `evidenceIndex.items`, `byId`, and `artifactIdentitiesByPaperId` to claim paper IDs. Call `evaluateFinalReportClaimUnits` with one claim unit; map its valid findings back to the parent `unitId` and attach `spanId`. Aggregate partial failures without losing valid findings.

```js
const scopedIds = new Set(claim.paperIds);
const scopedInput = {
  ...input,
  paperIds: input.paperIds.filter((id) => scopedIds.has(id)),
  papers: input.papers.filter((paper) => scopedIds.has(paper.paperId)),
  artifactIdentities: input.artifactIdentities?.filter((_, index) => scopedIds.has(input.paperIds[index]))
};
const scopedEvidence = {
  ...evidenceIndex,
  items: evidenceIndex.items.filter((item) => scopedIds.has(item.paperId)),
  byId: new Map([...evidenceIndex.byId].filter(([, item]) => scopedIds.has(item.paperId))),
  artifactIdentitiesByPaperId: new Map([...evidenceIndex.artifactIdentitiesByPaperId]
    .filter(([paperId]) => scopedIds.has(paperId)))
};
```

- [ ] **Step 5: Adjust baseline partial semantics.** In `compareFinalReportClaimPilot`, match valid findings before the unit-status check. If a valid finding satisfies a labeled positive or reports a supported control, record it even when the parent unit is incomplete; if no matching valid finding exists, keep the case `unassessed`. Do not turn an incomplete unit into a clean or missed case.

```js
const matches = findings.filter((finding) => finding.unitId === unit?.unitId
  && entry.quoteFragments.some((fragment) => finding.quote?.includes(fragment)));
if (unit?.status !== "completed" && !matches.length) {
  unassessed.push(entry.id);
  continue;
}
```

- [ ] **Step 6: Run the focused tests and `git diff --check`; confirm green.**
- [ ] **Step 7: Commit only the evaluator changes and tests.** `git add -- weekly-report/final-report-claim-span-evaluator.js weekly-report/final-report-claim-evaluator.js weekly-report/final-report-claim-baseline.js test/weekly-report-final-report-claim-span-evaluator.test.js test/weekly-report-final-report-claim-evaluator.test.js test/weekly-report-final-report-claim-baseline.test.js` then `git commit -m "feat: evaluate inventoried claims with scoped evidence"`.

### Task 4: Pair the control and inventory arms on fixed historical units

**Files:**
- Create: `scripts/run-final-report-claim-inventory-offline.mjs`
- Test: `test/weekly-report-final-report-claim-inventory-offline.test.js`

**Interfaces:**
- Consumes: `runOfflineFinalReportClaimInventoryComparison({ traceRoot, caseIds = ["red_team_misgrouped_as_gate", "maturity_claim_from_two_domains"], rounds = 4, maxCalls = 60, callModel, outputPath })`; the current `FINAL_REPORT_CLAIM_PILOT_BASELINE`, trace artifacts, and Tasks 1–3.
- Produces: `{ scope: "claim_inventory_ab", reports: [{ traceId, caseId, rounds: [{ round, control, experiment, callOrder }] }], callsUsed }`, written redacted to `outputPath` with `flag: "wx"`. Each arm records status, findings, baseline comparison, calls and duration; experiment also records the inventory and per-claim results.

- [ ] **Step 1: Write failing runner tests.** Build two temporary trace directories with the existing four JSON artifacts. Assert round 1 runs control then experiment, round 2 reverses, both see the same exact final Markdown and model options, and only the selected historical unit is evaluated. Assert a Trace containing `repair-result.json` makes zero calls, output path collision preserves the old file, a thrown error containing `Bearer example-token` is absent from the saved diagnostic, the Trace directory listing is unchanged, and `maxCalls: 1` stops with `call_budget_exceeded` rather than reporting a clean arm.

```js
const result = await runOfflineFinalReportClaimInventoryComparison({
  traceRoot, caseIds: ["maturity_claim_from_two_domains"], rounds: 2,
  outputPath, callModel: async (prompt, options) => {
    const request = JSON.parse(prompt);
    if (options.role === "final_report_claim_inventory") return JSON.stringify({
      unitId: request.unit.unitId,
      spans: request.spans.map(({ spanId }) => ({
        spanId, claims: [], noTargetReason: "该段没有目标跨论文断言。"
      }))
    });
    return JSON.stringify({ unitId: request.unit.unitId,
      verdict: "no_target_issue", findings: [] });
  }
});
assert.deepEqual(result.reports[0].rounds.map((item) => item.callOrder), [
  ["control", "experiment"], ["experiment", "control"]
]);
assert.equal(JSON.parse(await readFile(outputPath, "utf8")).scope, "claim_inventory_ab");
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-inventory-offline.test.js`; verify RED from missing export.**
- [ ] **Step 3: Implement read-only trace loading and paired scheduling.** Resolve a case ID from `FINAL_REPORT_CLAIM_PILOT_BASELINE`, locate exactly one unit whose text includes its quote fragment, reject repaired/admin-retried traces, build `input`/`evidenceIndex` with existing builders, and run control via `evaluateFinalReportClaimUnits({ units: [unit] })`. Run experiment via span split → inventory → scoped evaluation. Track inventory claim count per report and stop that report at 20, marking excess claims incomplete rather than silently dropping them. The budgeted `callModel` counts every initial/repair request; at limit it throws an `AbortError` that the runner converts to `call_budget_exceeded` and marks remaining arm/cases incomplete. `compareFinalReportClaimPilot` receives the original parent unit and mapped findings for each arm. Copy to a JSON tree before `redactTraceValue` to preserve repeated references, then exclusive-write.

```js
const budgetedCall = async (prompt, options) => {
  if (callsUsed >= maxCalls) {
    budgetExceeded = true;
    const error = new Error("Model-call budget exhausted.");
    error.name = "AbortError";
    throw error;
  }
  callsUsed += 1;
  return callModel(prompt, options);
};
await writeFile(outputPath,
  `${JSON.stringify(redactTraceValue(JSON.parse(JSON.stringify(diagnostic))), null, 2)}\n`,
  { flag: "wx" });
```

- [ ] **Step 4: Run the focused runner test, `npm run check`, and `git diff --check`; confirm green.**
- [ ] **Step 5: Commit only runner and test.** `git add -- scripts/run-final-report-claim-inventory-offline.mjs test/weekly-report-final-report-claim-inventory-offline.test.js` then `git commit -m "feat: compare inventory and baseline claim recall offline"`.

### Task 5: Run and audit the real targeted recall comparison

**Files:** No source edits unless a reproduced defect first gets a failing focused test.

- [ ] **Step 1: Use the already configured BigModel key only in the command process environment, never in source, command output, diagnostic, or commit.** Run `node scripts/run-final-report-claim-inventory-offline.mjs` with a fresh output path. Do not paste the key into the shell command or log.
- [ ] **Step 2: Inspect all four rounds of each targeted case.** For every inventory `span`, check exact Markdown text and whether the maturity heading and red-team mechanism statement were recorded as cross-paper claims. Compare each arm's `detected`, `missed`, `falseWarnings`, `unassessed`, model-call count, repairs, and duration. Check candidate paper IDs and Evidence Card sources against the original Trace, not only JSON shape.
- [ ] **Step 3: If a structural defect appears, reproduce it with a failing test, fix only that defect, and rerun `npm run check`.** If the model still labels a clear claim as non-target or loses a clear positive in targeted runs, record that as an experimental failure instead of adding historical case text to prompt rules.
- [ ] **Step 4: Record the measured result in the design document and report it to the user.** Do not start the four-report combined run from this plan; the structured adjudication experiment and a separate conditional integration decision come first.

## Self-Review Checklist

- [x] Existing evaluator stays the control; experimental context is opt-in.
- [x] Every source span and claim maps to exact final Markdown and same-version selected evidence.
- [x] Partial failure, call cap, input cap, sensitivity, exclusive output, and historical Trace preservation have tests.
- [x] The targeted real run can fail without silently becoming a pass or authorizing live integration.
