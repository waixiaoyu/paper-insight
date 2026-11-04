# Weekly Report Claim Adjudication Pilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a read-only, source-bound second review for validated cross-paper claim findings without changing weekly-report publication.

**Architecture:** Keep the current per-unit candidate evaluator unchanged. Build a bounded input for each candidate from its exact Markdown unit, relevant draft fields, and cited Evidence Card source excerpts; a separate adjudicator returns uphold, dismiss, needs-review, or unadjudicated. The offline runner records first-pass and adjudicated comparisons independently, then replays four historical reports twice.

**Tech Stack:** Node.js >=20.18.1, ESM, built-in `node:test`, existing `callWeeklyReportAgentModel`, JSON Trace artifacts.

**Spec:** `docs/superpowers/specs/2026-11-04-weekly-report-claim-adjudication-design.md`; original pilot `docs/superpowers/specs/2026-11-03-weekly-report-claim-evaluation-design.md`; broader scope `WEEKLY_REPORT_AGENT_LOOP_DEV.md` §9.15.

**Execution status (2026-11-04):** Tasks 1–4 are implemented and tested. Task 5 replay and source audit ran, but the pilot failed its stated acceptance criteria; see the result section in the adjudication design. No live integration followed. The checkboxes below remain the original step instructions, not a quality-acceptance claim.

## Global Constraints

- Keep the existing first-pass scope: only `## 报告导读` and `## 本周研究观察` / `## 本周趋势判断`, and only `mechanism_misgrouping` / `unsupported_trend`.
- Work in the current `main` checkout as requested for this ongoing workflow; preserve all existing untracked `outputs/` files. Do not push without a new request.
- This is an offline pilot. Do not modify the running job, published Markdown, Trace, recommendation list, administrator UI, or existing whole-report evaluator.
- The second pass handles only structurally valid candidate findings. No candidate means no second-pass call; it cannot repair first-pass false negatives.
- Each adjudication prompt, including instructions, is at most 30,000 characters. Do not truncate source excerpts or call an over-budget input complete. At most 20 candidates per report.
- Missing or foreign source, unsafe source content, invalid response, exhausted repair, or model failure is `unadjudicated`, not dismiss. Any such candidate makes adjudication `incomplete` while preserving other results.
- Keep candidate, upheld, dismissed, needs-review, and unadjudicated records separate. `needs_review` is processed but not confirmed; completed is not a report-quality pass.
- Never hard-code historical baseline paper IDs, target quotes, or case-specific examples into prompt rules; runtime inputs necessarily include the current candidate's actual IDs and quote. Do not persist raw model responses, raw exception messages, or API keys.
- Use `redactTraceValue` from `weekly-report/trace-store.js` for diagnostics. Reject an adjudication input if redaction would alter text before sending it to the model.
- Four historical traces must be independently replayed twice with the real configured model; report both first-pass and adjudicated detections, false warnings, incomplete cases, call count, and duration. No live integration based only on four reports.

---

## File Structure

- Create `weekly-report/final-report-claim-adjudication-input.js`: stable candidate ID, same-version source selection, prompt construction, sensitivity and input-budget checks.
- Create `weekly-report/final-report-claim-adjudicator.js`: one candidate per call, response validation, one targeted format repair, partial-result aggregation.
- Modify `weekly-report/final-report-claim-evaluator.js`: export its existing numeric-correction scope guard for reuse; do not change first-pass behavior.
- Modify `weekly-report/final-report-claim-baseline.js`: allow an unadjudicated positive to be `unassessed` rather than `missed`.
- Modify `scripts/run-final-report-claim-evaluation-offline.mjs`: run both stages and write a redacted, exclusive-create diagnostic with separate comparisons.
- Create `test/weekly-report-final-report-claim-adjudication-input.test.js` and `test/weekly-report-final-report-claim-adjudicator.test.js`; extend the existing evaluator, baseline, and offline runner tests.

### Task 1: Build a bounded, source-bound input per candidate

**Files:**
- Create: `weekly-report/final-report-claim-adjudication-input.js`
- Test: `test/weekly-report-final-report-claim-adjudication-input.test.js`

**Interfaces:**
- Consumes: `buildFinalReportClaimAdjudicationInput({ finding, unit, input, evidenceIndex, ordinal })`; `finding` is a validated first-pass finding with `evidence: [{ evidenceId, paperId, sources }]`.
- Produces: `{ status: "ready", candidateId, finding, promptBase, sourcesById }` or `{ status: "incomplete", candidateId, reason }`. `buildFinalReportClaimAdjudicationPrompt({ candidate, repairReason = "" })` returns `{ status: "ready", prompt }` or `{ status: "incomplete", reason: "input_budget_exceeded" }`.

- [ ] **Step 1: Write failing tests.** Make a synthetic final unit and two selected draft papers. Assert the prompt contains the exact unit and candidate quote, both implicated papers' full draft-field texts, only cited original `sourceId` excerpts (deduplicated), and selected ID/title pairs; it omits first-pass `level` and `suggestedEdit`. Assert a changed Markdown `unitId` changes `candidateId`; a foreign `sourceId`, an unknown cited evidence ID, a `Bearer example-token` excerpt, and a prompt over 30,000 characters each return `incomplete` with a distinct reason.

```js
const candidate = buildFinalReportClaimAdjudicationInput({ finding, unit, input, evidenceIndex, ordinal: 0 });
assert.equal(candidate.status, "ready");
const request = buildFinalReportClaimAdjudicationPrompt({ candidate });
assert.equal(request.status, "ready");
assert.match(request.prompt, /2610\.34965:S4:U000/u);
assert.ok(!request.prompt.includes("confirmed_mismatch"));
assert.equal(buildFinalReportClaimAdjudicationInput({
  finding: { ...finding, evidence: [{ ...finding.evidence[0], sources: [{ sourceId: "other:S1:U000", excerpt: "x" }] }] },
  unit, input, evidenceIndex, ordinal: 0
}).reason, "foreign_source_id");
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-adjudication-input.test.js`; verify RED from the missing export, not a test typo.**
- [ ] **Step 3: Implement the builder.** Hash `unitId`, `issueType`, `quote`, ordered `paperIds`, and ordinal. Resolve every `finding.evidence[].evidenceId` against `evidenceIndex.byId`, require matching paper and source IDs, and supply all draft texts for only `finding.paperIds`. Deduplicate sources by `sourceId`. Set the candidate reason as an untrusted hypothesis; include generic counter-check instructions for matching result metrics, mechanism, and scope, without any historical example. Compare the prompt payload with `redactTraceValue(payload)` before calling the model, then check serialized prompt length including any `repairReason`.

```js
const digest = createHash("sha256").update(JSON.stringify([
  unit.unitId, finding.issueType, finding.quote, finding.paperIds, ordinal
])).digest("hex").slice(0, 16);
const candidateId = `${unit.unitId}:${digest}`;
if (JSON.stringify(redactTraceValue(promptBase)) !== JSON.stringify(promptBase)) {
  return { status: "incomplete", candidateId, reason: "sensitive_input" };
}
```

- [ ] **Step 4: Run the focused test and `git diff --check`; confirm green.**
- [ ] **Step 5: Commit only the builder and its test.** `git add -- weekly-report/final-report-claim-adjudication-input.js test/weekly-report-final-report-claim-adjudication-input.test.js` then `git commit -m "feat: build bounded claim adjudication inputs"`.

### Task 2: Adjudicate candidates independently and retain all outcomes

**Files:**
- Create: `weekly-report/final-report-claim-adjudicator.js`
- Modify: `weekly-report/final-report-claim-evaluator.js`
- Test: `test/weekly-report-final-report-claim-adjudicator.test.js`
- Test: `test/weekly-report-final-report-claim-evaluator.test.js`

**Interfaces:**
- Consumes: `adjudicateFinalReportClaimFindings({ input, units, evidenceIndex, candidateFindings, callModel, signal })` and the Task 1 builders. `callModel(prompt, { role: "final_report_claim_adjudication", attemptType, signal })` is injected. Internal `validateFinalReportClaimAdjudicationResponse(raw, candidate)` returns `{ valid: true, value }` or `{ valid: false, reason }`.
- Produces: `{ status: "completed" | "incomplete", candidateFindings, findings, reviewFindings, dismissedFindings, unadjudicatedFindings, adjudications, calls, durationMs }`. Each retained finding keeps its original ID/quote/line/paper fields and adds `{ adjudication: { verdict, reason, sourceIds } }`.

- [ ] **Step 1: Write failing tests.** With four synthetic candidates, make one `uphold`, one `dismiss`, one `needs_review`, and one invalid response twice. Assert a valid upheld candidate survives, the dismissed candidate is absent from `findings`, review remains nonconfirmed, the failed candidate remains `unadjudicated`, aggregate status is `incomplete`, and earlier candidates are not rerun. Assert zero candidates produce zero model calls and `completed`. Test unknown/foreign `sourceIds`, wrong `candidateId`, missing Chinese reason, an `unsupported_trend` uphold citing only one paper, and a numeric correction in reason; each gets one local response repair and never becomes upheld if still invalid. Assert raw error messages containing `Authorization: Bearer example-token` do not appear anywhere in the result.

```js
const result = await adjudicateFinalReportClaimFindings({ input, units, evidenceIndex, candidateFindings, callModel });
assert.equal(result.status, "incomplete");
assert.equal(result.findings.length, 1);
assert.equal(result.dismissedFindings.length, 1);
assert.equal(result.reviewFindings[0].level, "needs_review");
assert.equal(result.unadjudicatedFindings.length, 1);
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-adjudicator.test.js test/weekly-report-final-report-claim-evaluator.test.js`; verify RED from the missing adjudicator export.**
- [ ] **Step 3: Export the existing `assertsNumericCorrection` guard and implement response validation.** Parse one JSON object, verify exact `candidateId` and verdict, require source IDs from the candidate's same-paper source map, require a source for `dismiss` and each implicated paper for `unsupported_trend` uphold, and allow a one-paper counterexample for `mechanism_misgrouping` uphold. Reject an independent numeric correction via the shared guard; do not validate semantic correctness merely from source existence.

```js
if (!Array.isArray(parsed.sourceIds) || new Set(parsed.sourceIds).size !== parsed.sourceIds.length) {
  return { valid: false, reason: "复核缺少有效且不重复的原文编号。" };
}
const used = parsed.sourceIds.map((id) => candidate.sourcesById.get(id));
if (used.some((source) => !source)) return { valid: false, reason: "复核引用了未提供的原文编号。" };
if (parsed.verdict === "uphold" && candidate.finding.issueType === "unsupported_trend"
  && candidate.finding.paperIds.some((id) => !used.some((source) => source.paperId === id))) {
  return { valid: false, reason: "趋势判断缺少所涉论文的原文来源。" };
}
```

- [ ] **Step 4: Implement sequential per-candidate calls and one targeted format repair.** Never call the model for an input marked `incomplete`. If one call throws, store only `ModelCallError`, not `error.message`; propagate `AbortError`. Preserve valid results from other candidates. If more than 20 candidates, mark candidates 21 onward `unadjudicated` with `candidate_limit_exceeded`.

```js
for (const [ordinal, finding] of candidateFindings.entries()) {
  const candidate = buildFinalReportClaimAdjudicationInput({
    finding, unit: units.find((entry) => entry.unitId === finding.unitId), input, evidenceIndex, ordinal
  });
  if (ordinal >= 20 || candidate.status !== "ready") {
    unadjudicatedFindings.push({ ...finding, candidateId: candidate.candidateId, reason: ordinal >= 20 ? "candidate_limit_exceeded" : candidate.reason });
    continue;
  }
  let accepted;
  let repairReason = "";
  for (const attemptType of ["initial", "response_repair"]) {
    const request = buildFinalReportClaimAdjudicationPrompt({ candidate, repairReason });
    if (request.status !== "ready") { repairReason = request.reason; break; }
    let raw;
    try {
      raw = await callModel(request.prompt, { role: "final_report_claim_adjudication", attemptType, signal });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      repairReason = "ModelCallError";
      break;
    }
    const checked = validateFinalReportClaimAdjudicationResponse(raw, candidate);
    if (checked.valid) { accepted = checked.value; break; }
    repairReason = checked.reason;
  }
  if (!accepted) unadjudicatedFindings.push({ ...finding, candidateId: candidate.candidateId, reason: repairReason });
  else adjudications.push(accepted);
}
```

- [ ] **Step 5: Run the focused tests and `git diff --check`; confirm green.**
- [ ] **Step 6: Commit only this task's files.** `git add -- weekly-report/final-report-claim-adjudicator.js weekly-report/final-report-claim-evaluator.js test/weekly-report-final-report-claim-adjudicator.test.js test/weekly-report-final-report-claim-evaluator.test.js` then `git commit -m "feat: adjudicate claim findings independently"`.

### Task 3: Keep incomplete adjudications distinct in baseline comparison

**Files:**
- Modify: `weekly-report/final-report-claim-baseline.js`
- Test: `test/weekly-report-final-report-claim-baseline.test.js`

**Interfaces:**
- Consumes: `compareFinalReportClaimPilot({ traceId, unitResults, findings, unadjudicatedFindings = [] })`. Existing callers without the new argument retain their current behavior.
- Produces: existing `{ detected, missed, falseConfirmed, falseWarnings, borderline, unassessed }`, with a labeled case added to `unassessed` when its matching candidate has not completed adjudication.

- [ ] **Step 1: Write a failing test.** A completed unit contains the clear red-team phrase; final `findings` is empty, but the matching candidate is `unadjudicated`. Assert the case is `unassessed`, not `missed`. Separately assert an actually clean, completed unit still yields `missed`, and a supported control is not counted clean when its candidate is unadjudicated.

```js
const comparison = compareFinalReportClaimPilot({
  traceId: latest, unitResults: [{ unitId: "u", status: "completed", text: clearQuote }],
  findings: [], unadjudicatedFindings: [{ unitId: "u", quote: clearQuote }]
});
assert.ok(comparison.unassessed.includes("red_team_misgrouped_as_gate"));
assert.ok(!comparison.missed.includes("red_team_misgrouped_as_gate"));
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-baseline.test.js`; verify RED because the current comparator reports `missed`.**
- [ ] **Step 3: Before classifying each baseline case, match `unadjudicatedFindings` by the same unit ID and exact quote fragment rule already used for valid findings.** If matched, push its ID to `unassessed` and continue. Keep the existing positive/negative matching logic otherwise unchanged.

```js
const pending = unadjudicatedFindings.some((finding) => finding.unitId === unit.unitId
  && entry.quoteFragments.some((fragment) => finding.quote?.includes(fragment)));
if (pending) { unassessed.push(entry.id); continue; }
```

- [ ] **Step 4: Run the focused test and `git diff --check`; confirm green.**
- [ ] **Step 5: Commit only comparator and test.** `git add -- weekly-report/final-report-claim-baseline.js test/weekly-report-final-report-claim-baseline.test.js` then `git commit -m "fix: distinguish unadjudicated claim baselines"`.

### Task 4: Wire the offline runner without changing historical artifacts

**Files:**
- Modify: `scripts/run-final-report-claim-evaluation-offline.mjs`
- Test: `test/weekly-report-final-report-claim-offline.test.js`

**Interfaces:**
- Consumes: Task 2's `adjudicateFinalReportClaimFindings`, Task 3's optional `unadjudicatedFindings`, existing trace loader and first-pass evaluator.
- Produces: each round has `candidateFindings` (first-pass), `findings` (upheld only), `reviewFindings`, `dismissedFindings`, `unadjudicatedFindings`, `adjudications`, `firstPassComparison`, `comparison` (post-adjudication), stage-tagged `calls`, `stageDurationsMs: { firstPass, adjudication }`, and combined `durationMs`. Retain `units` for text/status, with nested first-pass findings renamed `candidateFindings` to avoid implying confirmation.

- [ ] **Step 1: Write failing runner tests.** A fixture model returns a source-bound candidate for one unit and `no_target_issue` elsewhere, then `dismiss` when role is `final_report_claim_adjudication`; assert two separate comparisons, candidate retained for audit, final `findings` empty, and exactly one extra call per round. Add a second fixture where adjudication throws a message containing `Bearer example-token`; assert the round is `incomplete`, the candidate is `unadjudicated`, the on-disk diagnostic contains no token, and trace files are unchanged. Existing stale-artifact and exclusive-create tests remain green.

```js
const firstPassResponse = (prompt) => {
  const { unit } = JSON.parse(prompt);
  if (unit.section !== "observation") {
    return JSON.stringify({ unitId: unit.unitId, verdict: "no_target_issue", findings: [] });
  }
  return JSON.stringify({ unitId: unit.unitId, verdict: "finding", findings: [{
    issueType: "mechanism_misgrouping", level: "insufficient_support",
    quote: "两篇研究方法不同。", paperIds: ["2610.34965"],
    evidenceIds: ["2610.34965:methodFramework"],
    reason: "这一处跨论文机制表述需要核对。", suggestedEdit: "分别说明两篇研究的方法。"
  }] });
};
const result = await runOfflineFinalReportClaimPilot({
  traceRoot: root, traceIds: [traceId], rounds: 2, outputPath,
  callModel: async (prompt, options) => options.role === "final_report_claim_adjudication"
    ? JSON.stringify({ candidateId: JSON.parse(prompt).candidateId, verdict: "dismiss", reason: "两文讨论不同结果指标，可作为主题归纳。", sourceIds: ["2610.34965:S1:U000"] })
    : firstPassResponse(prompt)
});
assert.equal(result.reports[0].rounds[0].candidateFindings.length, 1);
assert.equal(result.reports[0].rounds[0].findings.length, 0);
```

- [ ] **Step 2: Run `node --test test/weekly-report-final-report-claim-offline.test.js`; verify RED from missing second-stage fields.**
- [ ] **Step 3: Wire the two stages.** Run adjudication even when one first-pass unit is `incomplete`, but only for its valid candidates. Merge status conservatively. Call `compareFinalReportClaimPilot` once on candidates for `firstPassComparison` and once on upheld findings with `unadjudicatedFindings` for final `comparison`. Stage-tag calls as `candidate` / `adjudication`; report both counts and elapsed times. Before `writeFile(..., { flag: "wx" })`, apply `redactTraceValue(diagnostic)`; do not overwrite or mutate trace files.

```js
const first = await evaluateFinalReportClaimUnits({
  input, units: units?.status === "ready" ? units.units : [], evidenceIndex, callModel
});
const second = await adjudicateFinalReportClaimFindings({
  input, units: first.units, evidenceIndex, candidateFindings: first.findings, callModel
});
const status = first.status === "completed" && second.status === "completed" ? "completed" : "incomplete";
const stageDurationsMs = { firstPass: first.durationMs, adjudication: second.durationMs };
const calls = [
  ...first.calls.map((call) => ({ stage: "candidate", ...call })),
  ...second.calls.map((call) => ({ stage: "adjudication", ...call }))
];
const firstPassComparison = compareFinalReportClaimPilot({ traceId, unitResults: first.units, findings: first.findings });
const comparison = compareFinalReportClaimPilot({
  traceId, unitResults: first.units, findings: second.findings,
  unadjudicatedFindings: second.unadjudicatedFindings
});
await writeFile(outputPath, `${JSON.stringify(redactTraceValue(diagnostic), null, 2)}\n`, { flag: "wx" });
```

- [ ] **Step 4: Run the focused runner test, `npm run check`, and `git diff --check`; confirm green.**
- [ ] **Step 5: Commit only runner and test.** `git add -- scripts/run-final-report-claim-evaluation-offline.mjs test/weekly-report-final-report-claim-offline.test.js` then `git commit -m "feat: replay two-stage claim adjudication offline"`.

### Task 5: Run real replay and audit the outcomes

**Files:** No source edits unless a reproduced failure first gets a failing focused test in Tasks 1–4.

- [ ] **Step 1: Run four specified historical traces twice with the configured real model; preserve credentials only in the command process environment and never in code, logs, or diagnostics.** Use a new `outputs/final-report-claim-pilot-*.json` path and leave all previous outputs untouched.

```powershell
# Supply GLM_CODING_API_KEY to this process through the approved local environment; never put its value in this file.
node scripts/run-final-report-claim-evaluation-offline.mjs
```

- [ ] **Step 2: Inspect every first-pass candidate and every `uphold` / `dismiss` / `needs_review` / `unadjudicated` result against the exact Markdown quote and local original excerpts.** Verify red-team and maturity clear cases in both rounds, the consensus negative control, all other labeled controls, and any new unlabeled finding. Record 1st/2nd-stage calls, repairs, and elapsed time separately.
- [ ] **Step 3: If a structural or source-handling defect appears, reproduce it with a failing focused test before a code change, then rerun `npm run check`.** If the model still trades a clear detection for a supported-case false alarm, report that limit rather than adding historical case text to the prompt.
- [ ] **Step 4: Report measured results and whether the pilot merits another iteration.** Do not integrate the live publishing pipeline or claim full §9.15 acceptance on this evidence alone.

## Self-Review Checklist

- [x] First-pass scope is unchanged; zero-candidate, partial-failure, and unadjudicated semantics have explicit tasks.
- [x] Original-source selection, same-paper IDs, input budget, sensitivity, output redaction, and exclusive diagnostics are covered.
- [x] Both first-pass and post-adjudication baseline results, cost, and the four-report two-round real replay are covered.
- [x] No title/description/reading-order coverage, automatic edit, publication gate, or live UI work is implied.
