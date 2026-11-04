import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFinalReportClaimAdjudicationInput,
  buildFinalReportClaimAdjudicationPrompt
} from "../weekly-report/final-report-claim-adjudication-input.js";
import { buildFinalReportClaimEvidence } from "../weekly-report/final-report-claim-evidence.js";
import { buildFinalReportEvaluationInput } from "../weekly-report/final-report-evaluation-input.js";

const ids = ["2610.34965", "2605.02697"];
const unit = {
  unitId: "draft-a:12", section: "observation", lineStart: 12, lineEnd: 14,
  text: "- **观察 1**\n  - 发现：两项研究均在执行前设置安全门。\n  - 边界：仅讨论受控任务。"
};
const paper = (paperId) => ({
  paperId, title: `Title ${paperId}`, researchProblem: `problem ${paperId}`,
  methodFramework: `method ${paperId}`, experimentsAndResults: `result ${paperId}`,
  limitationsAndConstraints: [`limit ${paperId}`],
  whyWorthReading: `value ${paperId}`, evidenceBoundary: `boundary ${paperId}`
});
const input = {
  status: "ready", paperIds: ids,
  papers: ids.map(paper)
};
const source = (paperId, suffix, excerpt) => ({
  sourceId: `${paperId}:${suffix}`, section: "Method", excerpt
});
const entries = [
  { evidenceId: `${ids[0]}:methodFramework`, paperId: ids[0], fieldPath: "methodFramework",
    text: "method one", sources: [source(ids[0], "S1:U000", "first original"), source(ids[0], "S1:U000", "first original")], sourceIssues: [] },
  { evidenceId: `${ids[1]}:methodFramework`, paperId: ids[1], fieldPath: "methodFramework",
    text: "method two", sources: [source(ids[1], "S2:U000", "second original")], sourceIssues: [] }
];
const evidenceIndex = { status: "ready", byId: new Map(entries.map((entry) => [entry.evidenceId, entry])) };
const finding = {
  unitId: unit.unitId, issueType: "mechanism_misgrouping", level: "confirmed_mismatch",
  quote: "两项研究均在执行前设置安全门。", lineNumber: 13,
  paperIds: ids, reason: "其中一篇并非执行前门控。", suggestedEdit: "分别描述。",
  evidence: entries.map((entry) => ({
    evidenceId: entry.evidenceId, paperId: entry.paperId,
    fieldPath: entry.fieldPath, excerpt: entry.text, sources: entry.sources
  }))
};

test("adjudication input binds the exact unit, implicated drafts, and cited original sources", () => {
  const candidate = buildFinalReportClaimAdjudicationInput({ finding, unit, input, evidenceIndex, ordinal: 0 });
  assert.equal(candidate.status, "ready");
  assert.equal(candidate.sourcesById.size, 2);
  const request = buildFinalReportClaimAdjudicationPrompt({ candidate });
  assert.equal(request.status, "ready");
  const prompt = JSON.parse(request.prompt);
  assert.equal(prompt.candidateId, candidate.candidateId);
  assert.equal(prompt.unit.text, unit.text);
  assert.equal(prompt.hypothesis.quote, finding.quote);
  assert.deepEqual(prompt.drafts.map((draft) => draft.paperId), ids);
  assert.equal(prompt.drafts[0].experimentsAndResults, input.papers[0].experimentsAndResults);
  assert.equal(prompt.drafts[1].evidenceBoundary, input.papers[1].evidenceBoundary);
  assert.deepEqual(prompt.sources.map((item) => item.sourceId), [`${ids[0]}:S1:U000`, `${ids[1]}:S2:U000`]);
  assert.deepEqual(prompt.selectedPapers.map((item) => item.paperId), ids);
  assert.equal(request.prompt.includes("confirmed_mismatch"), false);
  assert.equal(request.prompt.includes("分别描述。"), false);
  assert.ok(prompt.rules.some((rule) => rule.includes("结果指标")));
});

test("candidate identity changes with the Markdown version and prompt rules contain no baseline cases", () => {
  const original = buildFinalReportClaimAdjudicationInput({ finding, unit, input, evidenceIndex, ordinal: 0 });
  const updated = buildFinalReportClaimAdjudicationInput({ finding, unit: { ...unit, unitId: "draft-b:12" }, input, evidenceIndex, ordinal: 0 });
  assert.notEqual(original.candidateId, updated.candidateId);
  assert.equal(original.candidateId, buildFinalReportClaimAdjudicationInput({ finding, unit, input, evidenceIndex, ordinal: 0 }).candidateId);
  const prompt = JSON.parse(buildFinalReportClaimAdjudicationPrompt({ candidate: original }).prompt);
  assert.equal(JSON.stringify(prompt.rules).includes(ids[0]), false);
  assert.equal(JSON.stringify(prompt.rules).includes(finding.quote), false);
});

test("missing and foreign evidence never enters adjudication", () => {
  const unknown = buildFinalReportClaimAdjudicationInput({
    finding: { ...finding, evidence: [{ ...finding.evidence[0], evidenceId: "unknown" }] },
    unit, input, evidenceIndex, ordinal: 0
  });
  assert.equal(unknown.reason, "unknown_evidence_id");
  const foreign = buildFinalReportClaimAdjudicationInput({
    finding: { ...finding, evidence: [{ ...finding.evidence[0], sources: [source("2601.00001", "S1:U000", "other")] }] },
    unit, input, evidenceIndex, ordinal: 0
  });
  assert.equal(foreign.reason, "foreign_source_id");
});

test("sensitive text and over-budget prompts are not sent", () => {
  const unsafeIndex = { status: "ready", byId: new Map(evidenceIndex.byId) };
  unsafeIndex.byId.set(entries[0].evidenceId, {
    ...entries[0], sources: [source(ids[0], "S1:U000", "Authorization: Bearer example-token")]
  });
  const unsafeFinding = { ...finding, evidence: [{
    ...finding.evidence[0], sources: [source(ids[0], "S1:U000", "Authorization: Bearer example-token")]
  }, finding.evidence[1]] };
  const unsafe = buildFinalReportClaimAdjudicationInput({ finding: unsafeFinding, unit, input, evidenceIndex: unsafeIndex, ordinal: 0 });
  assert.equal(unsafe.reason, "sensitive_input");
  const largeInput = {
    ...input, papers: [{ ...input.papers[0], methodFramework: "x".repeat(31_000) }, input.papers[1]]
  };
  const largeCandidate = buildFinalReportClaimAdjudicationInput({ finding, unit, input: largeInput, evidenceIndex, ordinal: 0 });
  assert.equal(buildFinalReportClaimAdjudicationPrompt({ candidate: largeCandidate }).reason, "input_budget_exceeded");
});

test("adjudication refuses conflicting or unverifiable explicit arXiv paper versions", () => {
  const rawDraft = (rawId) => {
    const field = (text) => ({ text, evidenceRefs: ["method:0"] });
    return { paperId: rawId, paperDraft: {
      paperId: rawId, researchProblem: field("problem"), methodFramework: field("method"),
      experimentsAndResults: field("result"), limitationsAndConstraints: [field("limit")],
      readingValue: { whyWorthReading: field("value"), evidenceBoundary: field("boundary") }
    } };
  };
  const build = (selectedVersion, draftVersion, evidenceVersion) => {
    const selectedItems = ids.map((paperId) => ({
      reviewResult: { paperId: `${paperId}${selectedVersion}` },
      paper: { id: `https://arxiv.org/abs/${paperId}${selectedVersion}`, title: `Title ${paperId}` }
    }));
    const paperDrafts = ids.map((paperId) => rawDraft(`${paperId}${draftVersion}`));
    const evidenceEntries = ids.map((paperId) => ({
      paper: { id: `https://arxiv.org/abs/${paperId}${evidenceVersion}` },
      evidenceCard: { paperId: `${paperId}${evidenceVersion}`,
        method: { sources: [source(paperId, "S1:U000", `original ${paperId}`)] } }
    }));
    const builtInput = buildFinalReportEvaluationInput({
      markdown: `## 本周研究观察\n${unit.text}`, selectedItems, paperDrafts
    });
    const builtEvidence = buildFinalReportClaimEvidence({
      input: builtInput, paperDrafts, evidenceEntries
    });
    assert.equal(builtInput.status, "ready");
    assert.equal(builtEvidence.status, "ready");
    const cited = ids.map((paperId) => builtEvidence.byId.get(`${paperId}:methodFramework`));
    return buildFinalReportClaimAdjudicationInput({
      finding: { ...finding, evidence: cited }, unit, input: builtInput,
      evidenceIndex: builtEvidence, ordinal: 0
    });
  };
  assert.equal(build("v1", "v2", "v3").reason, "paper_version_mismatch");
  assert.equal(build("v1", "", "v1").reason, "paper_version_unverified");
  assert.equal(build("v1", "v1", "v1").status, "ready");
});

test("an explicit version cannot be treated as verified when the opposite artifact has no identity metadata", () => {
  const partialInput = {
    ...input, artifactIdentities: ids.map((paperId) => [`${paperId}v1`])
  };
  const candidate = buildFinalReportClaimAdjudicationInput({
    finding, unit, input: partialInput, evidenceIndex, ordinal: 0
  });
  assert.equal(candidate.reason, "paper_version_unverified");
});
