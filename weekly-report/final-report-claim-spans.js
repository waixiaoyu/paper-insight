import { createHash } from "node:crypto";

const incomplete = (unitId, reason) => ({ status: "incomplete", unitId, reason, spans: [] });

export const splitFinalReportClaimSpans = ({ unit, markdown } = {}) => {
  const unitId = String(unit?.unitId || "");
  const lines = String(markdown || "").split(/\r?\n/u);
  if (!unitId || !["lead", "observation", "trend"].includes(unit?.section)
    || !Number.isInteger(unit.lineStart) || !Number.isInteger(unit.lineEnd)
    || unit.lineStart < 1 || unit.lineEnd < unit.lineStart || unit.lineEnd > lines.length
    || typeof unit.text !== "string" || unit.text.length > 8_000) {
    return incomplete(unitId, "invalid_unit");
  }
  const original = lines.slice(unit.lineStart - 1, unit.lineEnd);
  if (original.filter((line) => line.trim()).join("\n") !== unit.text) {
    return incomplete(unitId, "source_line_mismatch");
  }

  const spans = [];
  for (const [index, line] of original.entries()) {
    if (!line.trim()) continue;
    const lineNumber = unit.lineStart + index;
    for (const match of line.matchAll(/[^。！？；]+[。！？；]?/gu)) {
      const startOffset = match.index;
      const endOffset = startOffset + match[0].length;
      const text = match[0];
      if (!text.trim()) continue;
      const digest = createHash("sha256").update(JSON.stringify([
        unitId, lineNumber, startOffset, endOffset, text
      ])).digest("hex").slice(0, 16);
      spans.push({
        spanId: `${unitId}:${lineNumber}:${digest}`, unitId, lineNumber,
        startOffset, endOffset, text
      });
    }
  }
  return spans.length
    ? { status: "ready", unitId, spans }
    : incomplete(unitId, "empty_unit");
};
