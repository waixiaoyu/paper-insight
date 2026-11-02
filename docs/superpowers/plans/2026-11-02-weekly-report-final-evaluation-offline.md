# Weekly Report Final Evaluation Offline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and validate an independent, non-publishing final-Markdown evaluator against four retained weekly reports before connecting it to the live publication pipeline.

**Architecture:** A pure input builder selects final Markdown and compact, validated per-paper artifacts without editorial-plan conclusions. An evaluator calls the configured model and validates every returned finding against the final Markdown and selected paper IDs. A read-only offline runner replays historical trace artifacts twice, compares findings with a small human-labeled baseline, and writes a new diagnostic file without changing jobs or published reports.

**Tech Stack:** Node.js >=20.18.1, ESM, built-in `node:test`, existing `callWeeklyReportAgentModel`, JSON trace artifacts.

**Spec:** `WEEKLY_REPORT_AGENT_LOOP_DEV.md`, section 9.15.

## Global Constraints

- No automatic rewriting, removal, total score, new publish state, or live pipeline change in this offline phase.
- A model error, malformed response, or over-budget input produces `incomplete`, never `completed` or `passed`.
- Findings cite an exact final-Markdown quote, selected paper IDs, evidence excerpt, Chinese reason, and minimum local edit; unsupported references are downgraded or rejected.
- Preserve all existing trace, publication, and untracked output files. The runner only creates a uniquely named diagnostic output.
- Run two independent model evaluations per real report; report clear positives, borderline cases, negative controls, errors, and durations separately.

---

## File Structure

- Create `weekly-report/final-report-evaluation-input.js`: validate and compact final Markdown plus selected paper drafts; enforce explicit input budget.
- Create `weekly-report/final-report-evaluator.js`: prompt, model invocation, response validation, and structured completed/incomplete result.
- Create `weekly-report/final-report-presentation.js`: deterministic checks for obvious final-Markdown affiliation display defects.
- Create `weekly-report/final-report-evaluation-baseline.js`: labeled historical cases and deterministic comparison logic.
- Create `scripts/run-final-report-evaluation-offline.mjs`: read-only four-trace replay and diagnostic output.
- Create focused tests under `test/weekly-report-final-report-*.test.js`.

### Task 1: Build an immutable final-report evaluation input

**Files:**
- Create: `weekly-report/final-report-evaluation-input.js`
- Test: `test/weekly-report-final-report-evaluation-input.test.js`

**Interfaces:**
- Consumes: `{ markdown, selectedItems, paperDrafts }` from assembled/selected trace artifacts.
- Produces: `buildFinalReportEvaluationInput({ markdown, selectedItems, paperDrafts })` returning `{ status: "ready", markdown, paperIds, papers }` or `{ status: "incomplete", reason, detail }`.

- [x] **Step 1: Write failing input tests.** Test valid ordered IDs, compact method/results/boundary fields, no editorial-plan content, duplicate/mismatched IDs, missing Markdown, and explicit over-budget failure. Example:

```js
test("evaluation input preserves the exact final Markdown", () => {
  const result = buildFinalReportEvaluationInput({
    markdown: "# 周报\n观察：两篇论文使用不同机制。",
    selectedItems: [{ paper: { id: "2610.34965" } }],
    paperDrafts: [{ paperId: "2610.34965", paperDraft: {
      researchProblem: { text: "攻击生成" }, methodFramework: { text: "批评与提案分离" },
      experimentsAndResults: { text: "攻击成功率上升" },
      limitationsAndConstraints: [{ text: "受基准限制" }],
      readingValue: { whyWorthReading: { text: "用于红队评估" }, evidenceBoundary: { text: "仅验证攻击任务" } }
    } }]
  });
  assert.equal(result.status, "ready");
  assert.equal(result.markdown, "# 周报\n观察：两篇论文使用不同机制。");
  assert.deepEqual(result.paperIds, ["2610.34965"]);
});
```

- [x] **Step 2: Run `node --test test/weekly-report-final-report-evaluation-input.test.js`; verify import/function failure.**
- [x] **Step 3: Implement `buildFinalReportEvaluationInput`.** Normalize arXiv URLs and version suffixes, align selected/draft IDs in order, copy only `.text` from approved draft fields, and return `incomplete` instead of truncating when Markdown or combined artifact text exceeds explicit conservative character budgets (40,000 / 30,000). Do not mutate inputs. Structural splitting for larger reports belongs to the later runtime-integration plan; this phase must mark such replay `incomplete`, never `passed`.
- [x] **Step 4: Run the focused test; verify all cases pass.**
- [x] **Step 5: Commit only Task 1 files.**

### Task 2: Evaluate final Markdown with source-bound findings

**Files:**
- Create: `weekly-report/final-report-evaluator.js`
- Create: `weekly-report/final-report-presentation.js`
- Test: `test/weekly-report-final-report-evaluator.test.js`
- Test: `test/weekly-report-final-report-presentation.test.js`

**Interfaces:**
- Consumes: Task 1 `ready` input and injected `callModel(prompt, { role, attemptType, signal })`.
- Produces: `evaluateFinalReport({ input, callModel, signal }) -> { status: "completed" | "incomplete", findings, reason?, durationMs, calls }`.
- Finding fields: `category`, `level`, `quote`, `paperIds`, `evidence` (array of `{ paperId, excerpt }`), `reason`, `suggestedEdit`.

- [x] **Step 1: Write failing evaluator tests.** Assert the prompt contains the exact final Markdown and selected compact evidence but no editorial plan; reject a finding whose `quote` is not in Markdown or whose ID is unselected; accept a correct finding with Chinese reason and excerpt; preserve `incomplete` on thrown model error, invalid JSON after one format repair, and aborted call. Example:

```js
test("a fabricated final quote cannot become a confirmed finding", async () => {
  const result = await evaluateFinalReport({
    input: readyInput,
    callModel: async () => JSON.stringify({ findings: [{
      category: "cross_paper", level: "confirmed_mismatch",
      quote: "最终稿没有这一句", paperIds: ["2610.34965"],
      evidence: [{ paperId: "2610.34965", excerpt: "批评与提案分离" }],
      reason: "这不是执行前防护。", suggestedEdit: "从共同防护结论移除该论文。"
    }] })
  });
  assert.equal(result.status, "incomplete");
});
```

- [x] **Step 2: Run `node --test test/weekly-report-final-report-evaluator.test.js`; verify expected failure.**
- [x] **Step 3: Implement the evaluator.** Request one JSON object with `findings` array; categories `cross_paper`, `reader_value`, `presentation`; levels `confirmed_mismatch`, `insufficient_support`, `needs_review`, `reader_improvement`, `presentation_defect`. Require exact quote membership, selected IDs, nonempty Chinese reason, and evidence excerpts found in the corresponding compact artifact for factual levels. Reject invalid outputs, then retry once with the validation reasons but without the old raw response. Include deterministic presentation findings. Record call durations and return explicit `incomplete` on final failure; propagate `AbortError`.
- [x] **Step 4: Run focused tests; verify all cases pass.**
- [x] **Step 5: Commit only Task 2 files.**

### Task 3: Replay four real reports and measure errors

**Files:**
- Create: `weekly-report/final-report-evaluation-baseline.js`
- Create: `scripts/run-final-report-evaluation-offline.mjs`
- Test: `test/weekly-report-final-report-evaluation-baseline.test.js`
- Test: `test/weekly-report-final-report-evaluation-offline.test.js`

**Interfaces:**
- Consumes: Task 2 evaluator, `assembled-report.json`, `selection-artifacts.json`, and `paper-drafts.json` from four specified trace directories.
- Produces: `compareFinalReportEvaluation({ traceId, findings })` with `detected`, `missed`, `falseConfirmed`, and `borderline` arrays; CLI diagnostics as a new JSON file under `outputs/`.

- [x] **Step 1: Write failing baseline and runner tests.** Include the October week-5 red-team grouping, October week-2 maturity claim, October week-3 and September week-4 borderline claims, and one supported negative quote per report. A stubbed `callModel` must permit a full no-write-to-trace replay. Assert missing artifacts give per-report `incomplete`, not a skipped or successful report.
- [x] **Step 2: Run both focused tests; verify missing-export failures.**
- [x] **Step 3: Implement compact human labels.** Store exact quote fragments and expected involved IDs/levels; compare a finding only when its quote covers the labeled claim and its IDs intersect the expected set. `falseConfirmed` counts only a `confirmed_mismatch` finding matching a supported negative control. Do not turn ambiguous cases into mandatory positives.
- [x] **Step 4: Implement the CLI.** Default to the four trace IDs in the spec, read artifacts without mutation, run two independent rounds, call the existing configured model, print a concise Chinese per-report table, and write `outputs/final-report-evaluation-offline-<timestamp>.json` using exclusive create (`flag: "wx"`). Include durations and incomplete reasons; never include API keys or raw model credentials in the diagnostic.
- [x] **Step 5: Run focused tests, `npm run check`, and the real four-report two-round replay if a model key is configured.** Record exact counts; do not claim live-pipeline readiness if the two clear cases are missed or a negative control is marked confirmed. If no key is configured, report that real replay remains unverified rather than treating mocks as real evidence.
- [x] **Step 6: Commit only Task 3 files and the plan.** Do not commit generated diagnostics without user request.

## Handoff Gate

The live publication stage and administrator UI are deliberately outside this plan. Review the two-round offline diagnostics against section 9.15's acceptance criteria first. If they pass, write a separate runtime-integration plan; if they fail, adjust the evaluator and repeat the replay without changing publication behavior.
