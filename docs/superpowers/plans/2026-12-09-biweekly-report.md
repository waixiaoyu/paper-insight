# Biweekly Reading List Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Default discovery to 14 days and publish new reading lists as upper/lower-half-month issues with doubled quantity defaults.

**Architecture:** The browser derives `halfOfMonth` from the recommendation list's local creation date and submits it with the job. The server and orchestrator retain weekly handling for old requests but pass half-month metadata to deterministic assembly and publication validation for new requests. Only user-visible new output changes; historical artifacts remain untouched.

**Tech Stack:** Node.js ES modules, native `node:test`, browser JavaScript, HTML.

**Spec:** `docs/superpowers/specs/2026-12-09-biweekly-report-design.md`

## Global Constraints

- Query default: rolling 14 days; user-selectable 7, 14, 30, unlimited remain as initial windows, with the existing insufficient-candidate expansion policy.
- Default counts: candidate 20, minimum recommended 6, report target 6, report maximum 10.
- Report issue uses recommendation list creation date: days 1–15 upper half, 16–end lower half; the server derives it from the report date.
- New title uses `上半月` or `下半月`; new YAML uses `half_of_month`; category remains `论文周报`.
- Legacy weekly input/output and historical files remain valid; no second publication-date filter.

---

### Task 1: Browser defaults and issue metadata

**Files:** Modify `public/index.html`, `public/app.js`; test `test/weekly-report-api.test.js`.

**Interfaces:** Browser request adds `halfOfMonth: 1|2` and uses `reportKey: YYYY-MM-half-N` for new jobs; existing `weekOfMonth` remains only for old artifacts.

- [x] Add tests asserting default HTML values 20/6/14/6/10, a new browser title for dates 15 and 16, and that job payload contains the half-month field without publication-date filtering.
- [x] Run `node --test test/weekly-report-api.test.js`; confirm the new assertions fail for missing defaults/title/field.
- [x] Change the HTML defaults and browser fallback defaults; calculate the issue from `createdAt`, preserve existing manual overrides, and pass it into the job payload.
- [x] Re-run the targeted test until green, then commit only these files.

### Task 2: Server and orchestrator metadata propagation

**Files:** Modify `server.js`, `weekly-report/orchestrator.js`, `weekly-report/schema.js`; test `test/weekly-report-job-api.test.js`, `test/weekly-report-orchestrator.test.js`, `test/weekly-report-schema.test.js` (if present).

**Interfaces:** A valid `halfOfMonth` survives job normalization as `reportMeta.halfOfMonth`; missing field retains `weekOfMonth`. Defaults become 6/10 but caller overrides still win.

- [x] Add tests for half-month job input, old weekly job input, and 6/10 default normalization.
- [x] Run targeted tests and confirm only the newly requested behavior fails.
- [x] Normalize `halfOfMonth` strictly to 1 or 2, use a half-month job key for new requests, and pass metadata through orchestrator artifacts; update option defaults.
- [x] Re-run targeted tests until green, then commit only these files.

### Task 3: Assembly, publication validation, and legacy compatibility

**Files:** Modify `weekly-report/report-writer.js`, `weekly-report/publish-guard.js`; test `test/weekly-report-assembler.test.js`, `test/weekly-report-publish-guard.test.js`.

**Interfaces:** `assembleWeeklyReportMarkdown({reportMeta:{date,month,halfOfMonth},...})` emits matching YAML/title/H1 and `half_of_month`; weekly `reportMeta.weekOfMonth` continues to emit the old format. Publication validation accepts either mode and rejects mismatched issue fields.

- [x] Add tests for 1st/15th/16th/month-end/cross-year title and metadata, mismatched half-month fields, and a legacy weekly fixture.
- [x] Run the targeted tests; verify new half-month cases fail.
- [x] Extend deterministic assembly and publication checks, retaining the old format when `halfOfMonth` is absent.
- [x] Re-run targeted tests until green, then commit only these files.

### Task 4: User-facing wording and full verification

**Files:** Modify `public/index.html`, `public/app.js`, `server.js`, `weekly-report/report-writer.js`, `weekly-report/publish-guard.js`, `weekly-report/final-report-claim-units.js` only where needed for new half-month wording; test affected tests.

**Interfaces:** New reports say `本期` where a weekly period would be misleading; old weekly headings remain readable and valid.

- [x] Add failing tests for new report headings/validation and title-normalization compatibility.
- [x] Run targeted tests and confirm red.
- [x] Update new-mode prompts, templates, headings, and readers; leave historical samples and internal identifiers alone.
- [x] Run `npm run check`, inspect `git diff --check`, then commit the implementation changes.
- [x] Restart the local service at the administrator's request; the old job was marked interrupted and the new service is healthy.

The old administrator-review job was still running when the restart was requested. After restart it is retained as `reject` with reason `agent_interrupted`; no active job remains, so the administrator can create a new report.
