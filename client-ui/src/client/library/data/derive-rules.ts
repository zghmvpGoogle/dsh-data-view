/** The 规则 models (overrides, grades, payouts) and the 变更 models (deviations, proposals, log). */
import type { DeriveContext } from './derive.ts'
import { clip, LAYER_NAMES, PAYOUT_KINDS, TEMPLATE_NAMES } from './names.ts'
import type { DeviationModel, GradeModel, LogRow, OverrideModel, PayoutModel, ProposalModel } from './model.ts'

type Json = any

/**
 * Overrides, grade rules, and payout rules.
 * @param ctx - shared lookups.
 * @returns the three lists.
 */
export function deriveRules(ctx: DeriveContext): { overrides: OverrideModel[]; grades: GradeModel[]; payouts: PayoutModel[] } {
  const { doc, nameOf, provenanceOf } = ctx
  const deviated = new Set<string>((doc.changeLog as Json[]).filter(c => c.field === 'machine.weight' && c.before !== c.after).map(c => c.target))
  const overrides = (doc.overrides as Json[]).map((o): OverrideModel => ({
    id: o.id, name: o.name, condition: o.condition, layer: (Array.isArray(o.layer) ? o.layer : [o.layer]).map((l: string) => LAYER_NAMES[l] ?? l).join('、'),
    change: o.change?.text ?? '', priority: o.priority, conf: o.meta.confidence, targets: (o.targets ?? []).map(nameOf), sources: o.meta.source ?? [],
    ...provenanceOf(o.id),
  })).sort((a, b) => a.priority - b.priority)
  const grades = (doc.gradeRules as Json[]).map((g): GradeModel => ({
    id: g.id, name: nameOf(g.id), groupBy: g.groupBy, conf: g.meta.confidence, sources: g.meta.source ?? [],
    lines: (g.lines ?? []).map((l: Json) => ({ group: Object.values(l.group ?? {}).join(''), target: l.targetLine, safety: l.safetyLine })),
    grades: g.grades.map((x: Json) => ({ name: x.name, rule: x.rule })),
    template: g.machine ? (TEMPLATE_NAMES[g.machine.template] ?? g.machine.template) : '未建模', weight: g.machine?.weight ? nameOf(g.machine.weight) : '',
    deviated: deviated.has(g.id), ...provenanceOf(g.id),
  }))
  const payouts = (doc.payoutRules as Json[]).map((p): PayoutModel => ({
    id: p.id, name: nameOf(p.id), kind: PAYOUT_KINDS[p.kind] ?? p.kind, formula: p.formula, conf: p.meta.confidence, sources: p.meta.source ?? [],
    template: p.machine ? (TEMPLATE_NAMES[p.machine.template] ?? p.machine.template) : '未建模', weight: p.machine?.weight ? nameOf(p.machine.weight) : '',
    deviated: deviated.has(p.id), ...provenanceOf(p.id),
  }))
  return { overrides, grades, payouts }
}

const show = (value: unknown, n = 80): string => value === null || value === undefined ? '—' : typeof value === 'string' ? clip(value, n) : clip(JSON.stringify(value), n)
const stamp = (iso: string): string => iso.slice(0, 16).replace('T', ' ')
const DECISION_KEY = /[（(]([A-Za-z0-9._-]+)[）)]/

/**
 * Weight deviations, change proposals, and the readable change log.
 * @param ctx - shared lookups.
 * @returns the three lists.
 */
export function deriveChanges(ctx: DeriveContext): { deviations: DeviationModel[]; proposals: ProposalModel[]; log: LogRow[] } {
  const { doc, nameOf } = ctx
  const changeLog = doc.changeLog as Json[]
  const deviations: DeviationModel[] = []
  for (const change of changeLog.filter(c => c.field === 'machine.weight' && c.before !== c.after)) {
    let dev = deviations.find(d => d.proposal === (change.proposal ?? null) && d.after === nameOf(change.after))
    if (!dev) {
      dev = {
        id: `dev_${deviations.length + 1}`, proposal: change.proposal ?? null, before: nameOf(change.before), after: nameOf(change.after),
        original: (doc.payoutRules as Json[]).find(p => p.id === 'payout_bonus_pool')?.formula ?? '', reason: change.reason, at: change.time, targets: [],
      }
      deviations.push(dev)
    }
    dev.targets.push(nameOf(change.target))
  }
  const proposals: ProposalModel[] = []
  for (const change of changeLog.filter(c => c.proposal)) {
    const found = proposals.find(p => p.id === change.proposal)
    if (found) found.changes++
    else proposals.push({ id: change.proposal, changes: 1, reason: change.reason, at: stamp(change.time) })
  }
  const log = changeLog.filter(c => !['meta.status', 'status'].includes(c.field)).slice().reverse().map((c): LogRow => ({
    seq: c.seq, time: stamp(c.time), target: nameOf(c.target), field: c.field,
    before: show(c.before), after: c.field === 'resolution' ? show(c.after?.decision, 120) : show(c.after),
    reason: clip(c.reason, 120), origin: c.origin, proposal: c.proposal ?? '',
    decisionKey: c.field === 'resolution' ? c.after?.decisionKey ?? '' : (DECISION_KEY.exec(c.reason ?? '')?.[1] ?? ''),
  }))
  return { deviations, proposals, log }
}
