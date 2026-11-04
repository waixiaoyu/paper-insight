import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildFrozenFinalReportClaimCandidate } from "../weekly-report/final-report-claim-structured-cases.js";

const selector = { caseId: "red_team_misgrouped_as_gate", expected: "clear",
  quote: "三项研究均在智能体动作下发前设置独立核验层",
  issueType: "mechanism_misgrouping", level: "confirmed_mismatch",
  paperIds: ["2610.34965"], evidenceIds: ["2610.34965:methodFramework"] };
const markdown = "# 周报\n## 本周研究观察\n说明。\n三项研究均在智能体动作下发前设置独立核验层。";
const unit = { unitId: "u1", section: "observation", lineStart: 4, lineEnd: 4,
  text: "三项研究均在智能体动作下发前设置独立核验层。" };
const source = { sourceId: "2610.34965:S1:U000", section: "Method", excerpt: "source text" };
const item = { evidenceId: "2610.34965:methodFramework", paperId: "2610.34965",
  fieldPath: "methodFramework", text: "方法摘要。", sources: [source], sourceIssues: [] };
const input = { status: "ready", markdown, paperIds: ["2610.34965"],
  papers: [{ paperId: "2610.34965", title: "Paper" }], artifactIdentities: [[]] };
const evidenceIndex = { status: "ready", byId: new Map([[item.evidenceId, item]]),
  items: [item], artifactIdentitiesByPaperId: new Map() };
const build = (overrides = {}) => buildFrozenFinalReportClaimCandidate({
  selector, units: [unit], input, evidenceIndex, ...overrides
});

test("four frozen selectors contain identities, not source excerpts or model answers", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/final-report-claim-structured-cases.json", import.meta.url)));
  assert.equal(fixture.length, 4);
  assert.equal(new Set(fixture.map((entry) => entry.caseId)).size, 4);
  assert.ok(fixture.every((entry) => entry.quote && entry.paperIds.length
    && entry.evidenceIds.every((id) => entry.paperIds.some((paperId) => id.startsWith(`${paperId}:`)))));
  assert.ok(fixture.every((entry) => !Object.hasOwn(entry, "sourceExcerpt")
    && !Object.hasOwn(entry, "verdict")));
});

test("frozen candidate binds an exact quote and authoritative local sources", () => {
  const result = build();
  assert.equal(result.status, "ready");
  assert.equal(result.finding.quote, selector.quote);
  assert.equal(result.candidate.status, "ready");
  assert.equal(result.candidate.sourcesById.get(source.sourceId).excerpt, source.excerpt);
  assert.equal(result.candidate.promptBase.hypothesis.reason, "核对这处跨论文断言与所引局部原文是否一致。");
  assert.equal(Object.hasOwn(result.candidate.promptBase, "expected"), false);
});

test("changed Markdown, duplicate quote, unknown paper and missing source remain incomplete", () => {
  assert.equal(build({ input: { ...input, markdown: markdown.replace("设置", "使用") } }).status, "incomplete");
  assert.equal(build({ units: [{ ...unit, text: `${unit.text}${unit.text}` }] }).status, "incomplete");
  assert.equal(build({ selector: { ...selector, paperIds: ["unknown"] } }).status, "incomplete");
  assert.equal(build({ evidenceIndex: { ...evidenceIndex,
    byId: new Map([[item.evidenceId, { ...item, sources: [] }]]) } }).status, "incomplete");
  assert.equal(build({ selector: { ...selector, evidenceIds: ["2610.34965:unknown"] } }).status, "incomplete");
});
