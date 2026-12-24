import { createHash } from "node:crypto";

const MAX_MARKDOWN_CHARS = 40_000;
const MAX_UNITS = 20;
const MAX_UNIT_CHARS = 8_000;

const incomplete = (reason, detail) => ({ status: "incomplete", reason, detail, units: [] });

const sectionOf = (heading) => {
  if (heading === "报告导读") return "lead";
  if (heading === "本周研究观察" || heading === "本期研究观察") return "observation";
  if (heading === "本周趋势判断") return "trend";
  return null;
};

export const extractFinalReportClaimUnits = (markdown) => {
  const exactMarkdown = String(markdown || "");
  if (exactMarkdown.length > MAX_MARKDOWN_CHARS) {
    return incomplete("input_budget_exceeded", "最终 Markdown 超过离线评估输入上限。");
  }

  const lines = exactMarkdown.split(/\r?\n/u);
  const digest = createHash("sha256").update(exactMarkdown).digest("hex").slice(0, 12);
  const units = [];
  let section = null;
  let current = [];
  let lineStart = 0;

  const flush = () => {
    if (!current.length) return;
    const text = current.map((entry) => entry.text).join("\n");
    units.push({
      unitId: `${digest}:${lineStart}`,
      section,
      lineStart,
      lineEnd: current.at(-1).lineNumber,
      text
    });
    current = [];
    lineStart = 0;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = line.match(/^##\s+(.+?)\s*$/u);
    if (heading) {
      flush();
      section = sectionOf(heading[1]);
      continue;
    }
    if (!section) continue;
    if (section === "lead" && line.trim() === "**重点论文导读**") continue;
    if (!line.trim()) {
      if (section === "lead") flush();
      continue;
    }
    const nextBlock = section !== "lead" && (
      /^\s*-\s*\*\*(?:观察|趋势)\s*\d+/u.test(line)
      || /^\s*#{3,6}\s+(?:观察|趋势)\s*\d+/u.test(line)
    );
    if (nextBlock) flush();
    if (!current.length) lineStart = index + 1;
    current.push({ lineNumber: index + 1, text: line });
  }
  flush();

  if (!units.length) return incomplete("missing_target_section", "最终稿缺少可检查的导读或研究观察／趋势内容。");
  if (units.length > MAX_UNITS) return incomplete("unit_count_exceeded", "目标段落数量超过离线评估上限。");
  if (units.some((unit) => unit.text.length > MAX_UNIT_CHARS)) {
    return incomplete("unit_budget_exceeded", "单个目标段落超过离线评估输入上限。");
  }
  return { status: "ready", units };
};
