import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFinalReportAdviceSource } from "../weekly-report/final-report-advice-source.js";

test("final advice source binds the exact Markdown version and keeps only selected identities", () => {
  const selectedItems = [{
    paper: { id: "2610.18927", title: "Runtime validation", summary: "not needed" },
    contextPacket: { paperId: "2610.18927", originalText: "private full text" },
    reviewResult: { paperId: "2610.18927", rawScore: 82 },
    llmApiKey: "secret-from-input"
  }];
  const paperDrafts = [{ paperId: "2610.18927", researchProblem: { text: "Question" } }];
  const source = buildFinalReportAdviceSource({ markdown: "# Report A", selectedItems, paperDrafts });
  const changed = buildFinalReportAdviceSource({ markdown: "# Report B", selectedItems, paperDrafts });

  assert.match(source.markdownSha256, /^[a-f0-9]{64}$/u);
  assert.notEqual(source.markdownSha256, changed.markdownSha256);
  assert.deepEqual(source.selectedItems, [{ paper: { id: "2610.18927", title: "Runtime validation" },
    contextPacket: { paperId: "2610.18927" }, reviewResult: { paperId: "2610.18927" } }]);
  assert.deepEqual(source.paperDrafts, paperDrafts);
  assert.doesNotMatch(JSON.stringify(source), /private full text|secret-from-input/u);
});
