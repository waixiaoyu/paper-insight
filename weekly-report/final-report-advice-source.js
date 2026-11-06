import { createHash } from "node:crypto";
import { redactTraceValue } from "./trace-store.js";

export const finalReportMarkdownSha256 = (markdown) => createHash("sha256")
  .update(String(markdown || "")).digest("hex");

export const buildFinalReportAdviceSource = ({ markdown, selectedItems = [], paperDrafts = [] } = {}) => ({
  markdownSha256: finalReportMarkdownSha256(redactTraceValue(markdown)),
  selectedItems: selectedItems.map((item) => ({
    paper: { id: item.paper?.id, title: item.paper?.title },
    contextPacket: { paperId: item.contextPacket?.paperId },
    reviewResult: { paperId: item.reviewResult?.paperId }
  })),
  paperDrafts
});
