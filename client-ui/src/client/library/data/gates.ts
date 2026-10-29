/** The seven release gates shown on the overview (prototype header). */
import type { Gate, LibraryKpi } from './model.ts'

/**
 * Compute the gate states.
 * @param input - import facts and the KPI numbers.
 * @returns the seven gates in order.
 */
export function deriveGates(input: { extractedAt: string; extractedBy: string; issues: number; decided: number; kpi: LibraryKpi }): Gate[] {
  const { kpi, decided, issues } = input
  return [
    { label: '方案导入', detail: `${input.extractedAt} · ${input.extractedBy}`, state: 'done' },
    { label: '双路抽取比对', detail: '未做第二路', state: 'todo' },
    // confirmed and auto-passed decisions are done (用户 2026-10-26); only pending ones keep the step open
    { label: '疑点决策', detail: `已完成 ${decided - kpi.issuesPending} / ${issues}${kpi.issuesPending ? ` · 待审 ${kpi.issuesPending}` : ''}`, state: decided === issues && kpi.issuesPending === 0 ? 'done' : decided > 0 ? 'active' : 'blocked' },
    { label: '原文用例', detail: `可执行 ${kpi.tests.executable} / ${kpi.tests.total}`, state: kpi.tests.executable === kpi.tests.total ? 'done' : 'blocked' },
    {
      label: '映射验证',
      detail: kpi.mappingKnown
        ? `已映射 ${kpi.mapped} / ${kpi.measures} · 已验证 ${kpi.verified}${kpi.verifiedSynthetic ? ` · 合成数据上验证 ${kpi.verifiedSynthetic}` : ''}`
        : '已验证 0 · 映射数据未接入',
      // verification on synthetic data checks the tools, not the real fields
      state: kpi.mappingKnown && kpi.verified === kpi.measures ? 'done' : kpi.verified > 0 || kpi.verifiedSynthetic > 0 ? 'active' : 'blocked',
    },
    { label: '历史对账', detail: '未对账', state: 'todo' },
    { label: '审批发布', detail: '前 6 步通过后', state: 'todo' },
  ]
}
