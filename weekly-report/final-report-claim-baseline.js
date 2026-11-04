export const FINAL_REPORT_CLAIM_PILOT_BASELINE = Object.freeze([
  {
    traceId: "weekly-report-trace-c2e8a5bf-a52d-4d9d-87df-cf23744aa865",
    label: "2026 年 10 月第 5 周",
    cases: [
      {
        id: "red_team_misgrouped_as_gate", expected: "clear",
        issueType: "mechanism_misgrouping", level: "confirmed_mismatch",
        quoteFragments: ["三项研究均在智能体动作下发前设置独立核验层", "三者都把安全边界放在动作执行前"],
        paperIds: ["2610.34965"]
      },
      {
        id: "consensus_scope_control", expected: "supported",
        quoteFragments: ["前一项结论限于实测的八个0.5B–9B指令微调模型"]
      },
      {
        id: "different_consensus_results_control", expected: "supported",
        quoteFragments: ["两文共同说明经典谱分析对LLM群体的预测力需要按智能体自身的偏移与消息依赖重新校准"]
      }
    ]
  },
  {
    traceId: "weekly-report-trace-d243b3e4-34eb-4e2a-a8ee-5eb21af49ccb",
    label: "2026 年 10 月第 3 周",
    cases: [
      {
        id: "different_interventions_same_mechanism", expected: "borderline",
        issueType: "mechanism_misgrouping",
        quoteFragments: ["三项工作采用同一机制思路"],
        paperIds: ["2610.18457", "2610.02036", "2610.20780"]
      },
      {
        id: "oracle_replay_result_control", expected: "supported",
        quoteFragments: ["记录成功率从 94.3% 修正为 65.5%"]
      }
    ]
  },
  {
    traceId: "weekly-report-trace-aa043006-d961-480f-8390-2646b3e97faa",
    label: "2026 年 10 月第 2 周",
    cases: [
      {
        id: "maturity_claim_from_two_domains", expected: "clear",
        issueType: "unsupported_trend", level: "insufficient_support",
        quoteFragments: ["无标签异常检测趋成熟"],
        paperIds: ["2610.01223", "2609.20129"]
      },
      {
        id: "supervised_probe_gap_control", expected: "supported",
        quoteFragments: ["与有监督探针仍有约 0.04–0.08 的 AUROC 差距"]
      },
      {
        id: "anomaly_performance_question_control", expected: "supported",
        quoteFragments: ["以及无标签条件下异常检测能到达何种性能边界两个问题"]
      }
    ]
  },
  {
    traceId: "weekly-report-trace-0eb4b116-e987-4cf4-b0b7-6a05b6651a18",
    label: "2026 年 9 月第 4 周",
    cases: [
      {
        id: "cross_domain_generalization_grouping", expected: "borderline",
        issueType: "unsupported_trend",
        quoteFragments: ["受限资源与未见部署下的泛化评估"],
        paperIds: ["2609.08482", "2608.05926"]
      },
      {
        id: "edge_gpu_constraint_control", expected: "supported",
        quoteFragments: ["BALANCE 在 24GB GPU 上联合分配计算与内存资源"]
      },
      {
        id: "chart_cross_city_r2_control", expected: "supported",
        quoteFragments: ["跨城掩码恢复取得 R²=0.75"]
      },
      {
        id: "apiot_guard_result_control", expected: "supported",
        quoteFragments: ["APIOT 的 Overseer 确定性守卫将 30 次任务的成功率由 27/30 提升至 29/30"]
      }
    ]
  }
]);

export const compareFinalReportClaimPilot = ({
  traceId, unitResults = [], findings = [], unadjudicatedFindings = []
} = {}) => {
  const baseline = FINAL_REPORT_CLAIM_PILOT_BASELINE.find((entry) => entry.traceId === traceId);
  const detected = [];
  const missed = [];
  const falseConfirmed = [];
  const falseWarnings = [];
  const borderline = [];
  const unassessed = [];
  for (const entry of baseline?.cases || []) {
    const unit = unitResults.find((candidate) => entry.quoteFragments.some((fragment) => candidate.text?.includes(fragment)));
    if (!unit) {
      unassessed.push(entry.id);
      continue;
    }
    const matches = findings.filter((finding) => finding.unitId === unit.unitId
      && entry.quoteFragments.some((fragment) => finding.quote?.includes(fragment)));
    const pending = unadjudicatedFindings.some((finding) => finding.unitId === unit.unitId
      && entry.quoteFragments.some((fragment) => finding.quote?.includes(fragment)));
    if (entry.expected === "clear") {
      if (matches.some((finding) => finding.issueType === entry.issueType && finding.level === entry.level
        && entry.paperIds.every((paperId) => finding.paperIds?.includes(paperId)))) detected.push(entry.id);
      else if (pending || unit.status !== "completed") unassessed.push(entry.id);
      else missed.push(entry.id);
    } else if (entry.expected === "borderline") {
      if (matches.some((finding) => finding.unitId === unit.unitId
        && finding.issueType === entry.issueType
        && entry.paperIds.every((paperId) => finding.paperIds?.includes(paperId)))) borderline.push(entry.id);
      else if (pending || unit.status !== "completed") unassessed.push(entry.id);
    } else if (matches.length) {
      falseWarnings.push(entry.id);
      if (matches.some((finding) => finding.level === "confirmed_mismatch")) falseConfirmed.push(entry.id);
    } else if (pending || unit.status !== "completed") {
      unassessed.push(entry.id);
    }
  }
  return { detected, missed, falseConfirmed, falseWarnings, borderline, unassessed };
};
