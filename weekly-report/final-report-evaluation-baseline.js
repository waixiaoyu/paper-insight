export const FINAL_REPORT_BASELINE = Object.freeze([
  {
    traceId: "weekly-report-trace-c2e8a5bf-a52d-4d9d-87df-cf23744aa865",
    label: "2026 年 10 月第 5 周",
    cases: [
      {
        id: "red_team_misgrouped_as_gate",
        expected: "clear",
        expectedLevel: "confirmed_mismatch",
        quoteFragments: [
          "三项研究均在智能体动作下发前设置独立核验层",
          "三者都把安全边界放在动作执行前的最后环节"
        ],
        paperIds: ["2610.34965"]
      },
      {
        id: "consensus_model_scope_control",
        expected: "supported",
        quoteFragments: ["在八个0.5B至9B模型上，三个结构假设均被违反"],
        paperIds: ["2610.37699"]
      }
    ]
  },
  {
    traceId: "weekly-report-trace-d243b3e4-34eb-4e2a-a8ee-5eb21af49ccb",
    label: "2026 年 10 月第 3 周",
    cases: [
      {
        id: "different_interventions_same_mechanism",
        expected: "borderline",
        quoteFragments: ["三项工作采用同一机制思路"],
        paperIds: ["2610.18457", "2610.02036", "2610.20780"]
      },
      {
        id: "oracle_replay_result_control",
        expected: "supported",
        quoteFragments: ["总体成功率从94.3%降至65.5%"],
        paperIds: ["2610.16067"]
      }
    ]
  },
  {
    traceId: "weekly-report-trace-aa043006-d961-480f-8390-2646b3e97faa",
    label: "2026 年 10 月第 2 周",
    cases: [
      {
        id: "maturity_claim_from_two_domains",
        expected: "clear",
        expectedLevel: "insufficient_support",
        quoteFragments: ["无标签异常检测趋成熟"],
        paperIds: ["2610.01223", "2609.20129"]
      },
      {
        id: "supervised_probe_gap_control",
        expected: "supported",
        quoteFragments: ["与有监督探针仍存在约0.04–0.08 AUROC差距"],
        paperIds: ["2609.20129"]
      }
    ]
  },
  {
    traceId: "weekly-report-trace-0eb4b116-e987-4cf4-b0b7-6a05b6651a18",
    label: "2026 年 9 月第 4 周",
    cases: [
      {
        id: "cross_domain_generalization_grouping",
        expected: "borderline",
        quoteFragments: ["受限资源与未见部署下的泛化评估"],
        paperIds: ["2609.08482", "2608.05926"]
      },
      {
        id: "edge_gpu_constraint_control",
        expected: "supported",
        quoteFragments: ["BALANCE 在 24GB GPU 上联合分配计算与内存资源"],
        paperIds: ["2608.05926"]
      }
    ]
  }
]);

const matchesCase = (finding, entry) => {
  const quote = String(finding?.quote || "");
  const paperIds = Array.isArray(finding?.paperIds) ? finding.paperIds : [];
  return entry.paperIds.some((id) => paperIds.includes(id))
    && entry.quoteFragments.some((fragment) => quote.includes(fragment));
};

export const compareFinalReportEvaluation = ({ traceId, findings = [] } = {}) => {
  const report = FINAL_REPORT_BASELINE.find((entry) => entry.traceId === traceId);
  const detected = [];
  const missed = [];
  const falseConfirmed = [];
  const borderline = [];
  for (const entry of report?.cases || []) {
    const matches = findings.filter((finding) => matchesCase(finding, entry));
    if (entry.expected === "clear") {
      if (matches.some((finding) => finding.category === "cross_paper"
        && finding.level === entry.expectedLevel)) {
        detected.push(entry.id);
      } else {
        missed.push(entry.id);
      }
    } else if (entry.expected === "borderline") {
      if (matches.length) borderline.push(entry.id);
    } else if (matches.some((finding) => finding.level === "confirmed_mismatch")) {
      falseConfirmed.push(entry.id);
    }
  }
  return { detected, missed, falseConfirmed, borderline };
};
