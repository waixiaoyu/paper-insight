import { formatDurationMs } from "./duration-format.js";

const reasonLabels = Object.freeze({
  call_budget_exceeded: "已达到本次评估的模型调用上限。",
  model_call_failed: "模型调用失败，未检查完全部内容。",
  model_unavailable: "当前没有可用的评估模型配置。",
  inventory_incomplete: "跨论文主张清单未能完整生成。",
  evaluation_incomplete: "部分跨论文主张未能完成核对。",
  missing_source: "缺少最终稿对应的逐篇内容快照。",
  missing_evidence: "缺少可定位的论文原文证据。",
  version_mismatch: "评估记录与当前发布稿版本不一致。",
  paper_identity_mismatch: "逐篇内容和证据的论文身份不一致。",
  paper_version_mismatch: "逐篇内容和证据引用了不同论文版本。",
  paper_version_unverified: "论文版本无法在逐篇内容与证据间对应。",
  service_restarted: "服务重启中断了辅助评估，本次没有自动续跑。",
  advice_start_failed: "辅助评估启动失败，周报发布不受影响。",
  connection_failed: "无法连接本地服务，暂时不能读取辅助评估。",
  record_unavailable: "辅助评估记录不存在或已按保留策略清理。"
});

const levelLabels = Object.freeze({
  confirmed_mismatch: "明确冲突提示",
  insufficient_support: "证据边界提示",
  needs_review: "需要复核"
});

export const weeklyReportAdviceView = (record = {}) => {
  const status = String(record.status || "not_started");
  const findings = (Array.isArray(record.findings) ? record.findings : [])
    .map((item) => ({ ...item,
      levelLabel: levelLabels[item.level] || "辅助意见",
      sources: Array.isArray(item.sources) ? item.sources : [] }));
  const checked = Math.max(0, Number(record.checkedUnits) || 0);
  const unchecked = Math.max(0, Number(record.uncheckedUnits) || 0);
  const total = checked + unchecked;
  const start = Date.parse(record.startedAt || "");
  const end = Date.parse(record.completedAt || "");
  const elapsed = Number.isFinite(start)
    ? formatDurationMs(Math.max(0, (Number.isFinite(end) ? end : Date.now()) - start))
    : "";
  const meta = [total ? `已检查 ${checked}/${total} 段` : "", elapsed ? `耗时 ${elapsed}` : ""]
    .filter(Boolean).join(" · ");
  if (status === "running") return { status, title: "辅助评估进行中",
    detail: `已检查 ${checked}/${total || "?"} 段。周报已生成，评估不会阻断发布。`,
    meta, findings };
  if (status === "completed") return { status,
    title: findings.length ? `发现 ${findings.length} 条辅助意见` : "未发现目标问题",
    detail: findings.length
      ? "以下意见仅供管理员复核，不会修改已发布稿件。"
      : "已检查跨论文机制错归和过宽趋势；不代表整稿通过。",
    meta, findings };
  if (status === "incomplete") return { status, title: "辅助评估未完成",
    detail: `${reasonLabels[record.reason] || "部分内容未能完成核对。"}${unchecked ? `仍有 ${unchecked} 段未检查。` : ""}已发布稿件不受影响。`,
    meta, findings };
  return { status: "not_started", title: "本期没有自动评估",
    detail: "历史周报不会自动补跑；已发布稿件不受影响。", meta: "", findings: [] };
};
