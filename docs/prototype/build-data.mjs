// Build the metric-library prototype's data file from data/library.
// Usage: node docs/prototype/build-data.mjs  → docs/prototype/prototype-data.json
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libRoot = join(here, '../../data/library')
const index = JSON.parse(readFileSync(join(libRoot, 'index.json'), 'utf8'))
const mappings = JSON.parse(readFileSync(join(libRoot, 'mappings.json'), 'utf8')).mappings
const proposalFiles = ['lp-3b05813f0718', 'lp-53c4ecd53bad', 'lp-5ee04639fe7e', 'lp-b2faa1acce87', 'lp-ceb3c093cd0d', 'lp-fa4676954206']
const proposals = proposalFiles.map(id => JSON.parse(readFileSync(join(libRoot, 'proposals', `${id}.json`), 'utf8')))

const TEMPLATE_NAMES = {
  piecewise_linear: '分段线性', ratio_to_target: '达成率比例', range_to_adjust: '区间加减分', rule_table: '规则表',
  daily_breach_penalty: '按日超标扣分', per_event_penalty: '按次扣分', volume_incentive: '按量激励', grade_adjust: '调级',
  lines_rank: '分数线 + 强排评级', per_unit_pool: '按单量计奖金包', allocate_by_multiple: '按倍数分配', rank_penalty: '强排扣罚',
}
/** Templates the prototype's evaluator can execute (the rest have no evaluator yet). */
const EVALUATED = new Set(['piecewise_linear', 'range_to_adjust', 'ratio_to_target'])
const CATEGORY = { weight: '权重项', adjust: '调分项', grade: '调级项' }
const DIRECTION = { higher: '越高越好', lower: '越低越好', none: '无方向' }
const UNIT = { ratio: '%', minute: '分钟', order: '单', count: '次', point: '分' }
const PAYOUT_NAMES = {
  payout_bonus_pool: '月度奖金包', payout_allocation: '奖金分配', payout_penalty: '极差扣罚', payout_penalty_boundary: '扣罚分界',
  payout_station_total: '站点奖惩总额', payout_special_day_pool: '特殊日奖金包', payout_special_day_allocation: '特殊日分配',
  payout_special_day_penalty: '特殊日扣罚', payout_accident_waiver: '事故扣罚豁免',
}
const LAYER = { scoring: '计分', grading: '评级', payout: '奖惩', metric: '指标', target: '目标', aggregation: '汇总' }

const clip = (text, n) => (text ?? '').length > n ? `${text.slice(0, n)}…` : (text ?? '')
const trim = n => +n.toFixed(4)
const fmtValue = (value, unit) => unit === 'ratio' ? `${trim(value * 100)}%` : `${trim(value)}`

/** Evaluate a numeric expression node with test parameters. */
function evalNode(node, params) {
  if (typeof node === 'number') return node
  if (node.param !== undefined) return params[node.param]
  if (node.op === 'mul') return node.args.reduce((acc, arg) => acc * evalNode(arg, params), 1)
  return Number.NaN
}

/** Label an anchor value: numbers formatted, expressions written out. */
function exprLabel(node, unit) {
  if (typeof node === 'number') return fmtValue(node, unit)
  if (node.param !== undefined) return node.param
  if (node.op === 'mul') return node.args.map(arg => exprLabel(arg, unit === 'ratio' && typeof arg === 'number' ? 'plain' : unit)).join('×')
  return '?'
}

function piecewise(x, anchors, lo, hi) {
  const pts = anchors.map(a => [a.v, a.s]).sort((a, b) => a[0] - b[0])
  const clamp = y => Math.min(hi, Math.max(lo, y))
  if (x <= pts[0][0]) return clamp(pts[0][1])
  if (x >= pts.at(-1)[0]) return clamp(pts.at(-1)[1])
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]
      return clamp(y0 + (y1 - y0) * (x - x0) / (x1 - x0))
    }
  }
}

/** Run one test case; undefined when its template has no evaluator. */
function runCase(rule, testCase) {
  if (!rule || !EVALUATED.has(rule.template)) return undefined
  const params = testCase.input.params ?? {}
  const x = testCase.input.X ?? testCase.input.x ?? testCase.input.value
  if (rule.template === 'ratio_to_target') return Math.min(rule.params.cap, x / evalNode(rule.params.target, params) * rule.params.scale)
  const anchors = rule.params.anchors.map(a => ({ v: evalNode(a.value, params), s: a.score }))
  const [lo, hi] = rule.params.range ?? [rule.params.min, rule.params.max]
  return piecewise(x, anchors, lo, hi)
}

/** One-line description of a non-anchor scoring rule's parameters. */
function paramsSummary(rule, unit) {
  const p = rule.params ?? {}
  switch (rule.template) {
    case 'ratio_to_target': return `得分 = 实际值 ÷ 目标值 ${exprLabel(p.target, unit)} × ${p.scale}，上限 ${p.cap}`
    case 'daily_breach_penalty': return `日阈值 ${fmtValue(p.threshold, 'ratio')}；每超标 1 天 ${p.perDay} 分；月上限 ${p.monthlyCap} 分`
    case 'per_event_penalty': return `每次 ${p.perEvent} 分；上限 ${p.cap} 分`
    case 'volume_incentive': return `满 ${p.gate} 单起算；每 ${p.step} 单 +${p.perStep} 分；上限 ${p.cap} 分`
    case 'grade_adjust': return `${(p.bands ?? []).map(b => `${b.min}${b.max === null ? ' 及以上' : `–${b.max}`}：${b.downgrade === 'to_worst' ? '降至极差' : `降 ${b.downgrade} 级`}`).join('；')}；已为极差时：${p.atWorst ?? '—'}`
    case 'rule_table': return (p.items ?? []).map(item => `${item.name}（${(item.rules ?? []).length} 条）`).join('、')
    default: return clip(JSON.stringify(p), 200)
  }
}

function buildCity(entry) {
  const L = JSON.parse(readFileSync(join(libRoot, entry.dir, 'library.json'), 'utf8'))
  const blocks = new Map(L.sourceBlocks.map(b => [b.id, b]))
  const usedBlocks = new Set()
  const src = ids => (ids ?? []).filter(id => blocks.has(id)).map(id => (usedBlocks.add(id), id))
  const names = new Map([...L.measures, ...L.metrics].map(o => [o.id, o.name]))
  for (const r of L.scoringRules) names.set(r.id, r.item)
  for (const o of L.overrides) names.set(o.id, o.name)
  for (const g of L.gradeRules) names.set(g.id, g.id === 'grade_monthly' ? '月度评级' : '特殊日评级')
  for (const p of L.payoutRules) names.set(p.id, PAYOUT_NAMES[p.id] ?? clip(p.formula, 18))
  const nameOf = id => names.get(id) ?? id
  const metricById = new Map(L.metrics.map(m => [m.id, m]))
  const measureIds = new Set(L.measures.map(m => m.id))
  const mapped = new Map(mappings.filter(m => m.kind === 'measure').map(m => [m.target, m]))

  /** Render a formula AST with measure names: the single source of the displayed formula. */
  function renderAst(node, parentPrec = 0) {
    if (node == null) return ''
    if (node.ref !== undefined) return nameOf(node.ref)
    if (typeof node === 'number') return String(node)
    if (node.const !== undefined) return String(node.const)
    if (node.param !== undefined) return node.param
    const prec = { add: 1, sub: 1, mul: 2, div: 2 }[node.op] ?? 3
    if (node.op === 'min') return `min(${node.args.map(a => renderAst(a)).join(', ')})`
    const sym = { add: ' + ', sub: ' − ', mul: ' × ', div: ' ÷ ' }[node.op]
    const text = node.args.map((a, i) => renderAst(a, i === 0 ? prec : prec + 0.5)).join(sym)
    return prec < parentPrec ? `(${text})` : text
  }
  const astRefs = node => node == null ? [] : node.ref !== undefined ? [node.ref] : (node.args ?? []).flatMap(astRefs)

  // Test cases, run per rule.
  const ruleById = new Map([...L.scoringRules, ...L.gradeRules, ...L.payoutRules].map(r => [r.id, r]))
  const tests = new Map()
  for (const tc of L.testCases) {
    const t = tests.get(tc.rule) ?? { total: 0, executable: 0, passed: 0 }
    const got = runCase(ruleById.get(tc.rule), tc)
    t.total++
    if (got !== undefined && !Number.isNaN(got)) {
      t.executable++
      if (Math.abs(got - tc.expected) < 1e-6) t.passed++
    }
    tests.set(tc.rule, t)
  }

  // Deviations: rule weights rewired by the change log away from the scheme's measure.
  const weightChanges = L.changeLog.filter(c => c.field === 'machine.weight' && c.before !== c.after)
  const deviations = []
  for (const change of weightChanges) {
    let dev = deviations.find(d => d.proposal === change.proposal && d.afterId === change.after)
    if (!dev) {
      dev = { id: `dev_${deviations.length + 1}`, proposal: change.proposal ?? null, before: nameOf(change.before), beforeId: change.before, after: nameOf(change.after), afterId: change.after, reason: change.reason, at: change.time, targets: [] }
      deviations.push(dev)
    }
    dev.targets.push(nameOf(change.target))
  }
  const bonus = L.payoutRules.find(p => p.id === 'payout_bonus_pool')
  for (const dev of deviations) dev.original = bonus?.formula ?? ''
  const deviatedTargets = new Set(weightChanges.map(c => c.target))

  const issueRefs = id => L.validationIssues.filter(i => (i.refs ?? []).includes(id)).map(i => i.id)

  const items = L.scoringRules.map(rule => {
    const metric = metricById.get(rule.metric)
    const unit = metric?.unit ?? 'point'
    const conf = Math.min(rule.meta.confidence, metric?.meta.confidence ?? 1)
    const refs = metric ? astRefs(metric.formula.ast) : []
    const display = metric?.formula.display ?? ''
    const missing = [...new Set(refs.filter(r => measureIds.has(r) || metricById.has(r)).map(nameOf))].filter(n => !display.includes(n))
    let anchors = null
    if (rule.params?.anchors) {
      const pts = rule.params.anchors.map(a => ({ label: exprLabel(a.value, unit), score: a.score }))
      const scores = pts.map(p => p.score)
      const lo = Math.min(0, ...scores), hi = Math.max(...scores)
      // Left to right by metric value: ascending score when higher is better, descending when lower is.
      const ordered = [...pts].sort((a, b) => rule.params.direction === 'lower' ? b.score - a.score : a.score - b.score)
      anchors = ordered.map((p, i) => ({
        ...p,
        x: ordered.length === 1 ? 50 : 6 + i / (ordered.length - 1) * 88,
        y: 10 + (1 - (p.score - lo) / (hi - lo || 1)) * 70,
      }))
    }
    const deps = (metric?.dependencies ?? []).filter(id => measureIds.has(id)).map(id => ({ id, name: nameOf(id), mapped: mapped.has(id) }))
    const paramsText = rule.params?.anchors ? '' : paramsSummary(rule, unit)
    return {
      id: rule.id, metricId: rule.metric ?? null, name: rule.item, category: rule.category, categoryName: CATEGORY[rule.category],
      weight: rule.weight ?? null, range: rule.scoreRange ?? rule.params?.range ?? null,
      template: rule.template, templateName: TEMPLATE_NAMES[rule.template] ?? rule.template,
      direction: DIRECTION[rule.params?.direction ?? metric?.direction ?? 'none'], unit: UNIT[unit] ?? unit,
      definition: metric?.definition ?? '', formula: metric ? renderAst(metric.formula.ast) : '', formulaDisplay: display, formulaMissing: missing,
      granularity: metric?.granularity ?? '', timeScope: metric?.timeScope ?? rule.period ?? '', scope: metric?.scope ?? '',
      conf: trim(conf), ruleConf: rule.meta.confidence, metricConf: metric?.meta.confidence ?? null,
      anchors, paramsText,
      sources: src([...(rule.meta.source ?? []), ...(metric?.meta.source ?? [])].filter((v, i, a) => a.indexOf(v) === i)),
      deps, overrides: L.overrides.filter(o => (o.targets ?? []).includes(rule.id)).map(o => o.name),
      issues: [...new Set([...issueRefs(rule.id), ...(rule.metric ? issueRefs(rule.metric) : [])])],
      tests: tests.get(rule.id) ?? { total: 0, executable: 0, passed: 0 },
      evaluator: EVALUATED.has(rule.template),
    }
  })

  const usedBy = id => L.metrics.filter(m => m.dependencies.includes(id)).map(m => m.name)
  const measures = L.measures.map(m => {
    const map = mapped.get(m.id)
    return {
      id: m.id, name: m.name, aliases: m.aliases ?? [], aggregation: m.aggregation, filter: m.filter, unit: UNIT[m.unit] ?? m.unit,
      conf: m.meta.confidence, sources: src(m.meta.source),
      mapping: map ? { table: map.table ?? '', value: map.value ?? map.sql ?? '', note: map.note ?? '', origin: map.origin === 'model' ? '模型提出' : '分析师', columns: (map.columns ?? []).length, updatedAt: map.updatedAt } : null,
      usedBy: usedBy(m.id),
    }
  }).sort((a, b) => (a.mapping ? 1 : 0) - (b.mapping ? 1 : 0))

  const sevRank = { error: 0, warning: 1 }
  const issues = L.validationIssues.map(i => {
    const parts = i.suggestion.split(/[，；]\s*或(?:者)?/).map(s => s.trim()).filter(Boolean)
    return {
      id: i.id, kind: i.kind, severity: i.severity, location: i.location, problem: i.problem, original: i.original, draft: i.draft,
      suggestion: i.suggestion, options: parts.length > 1 ? parts : [], refs: (i.refs ?? []).map(nameOf), sources: src(i.source),
      blockingHint: /不要用|确认前|待.*确认|暂不/.test(i.suggestion),
      legacy: i.resolution ? { at: i.resolution.at, same: i.resolution.decision === i.suggestion } : null,
    }
  }).sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || a.id - b.id)

  const overrides = L.overrides.map(o => ({
    id: o.id, name: o.name, condition: o.condition, layer: (Array.isArray(o.layer) ? o.layer : [o.layer]).map(l => LAYER[l] ?? l).join('、'),
    change: o.change?.text ?? '', priority: o.priority, conf: o.meta.confidence, targets: (o.targets ?? []).map(nameOf), sources: src(o.meta.source),
  })).sort((a, b) => a.priority - b.priority)

  const grades = L.gradeRules.map(g => ({
    id: g.id, name: nameOf(g.id), groupBy: g.groupBy, conf: g.meta.confidence, sources: src(g.meta.source),
    lines: (g.lines ?? []).map(l => ({ group: Object.values(l.group ?? {}).join(''), target: l.targetLine, safety: l.safetyLine })),
    grades: g.grades.map(x => ({ name: x.name, rule: x.rule })),
    template: g.machine ? (TEMPLATE_NAMES[g.machine.template] ?? g.machine.template) : '未建模', weight: g.machine?.weight ? nameOf(g.machine.weight) : '',
    deviated: deviatedTargets.has(g.id),
  }))
  const KIND = { bonus_pool: '奖金包', bonus_allocation: '分配', penalty: '扣罚', boundary: '边界规则' }
  const payouts = L.payoutRules.map(p => ({
    id: p.id, name: nameOf(p.id), kind: KIND[p.kind] ?? p.kind, formula: p.formula, conf: p.meta.confidence, sources: src(p.meta.source),
    template: p.machine ? (TEMPLATE_NAMES[p.machine.template] ?? p.machine.template) : '未建模', weight: p.machine?.weight ? nameOf(p.machine.weight) : '',
    deviated: deviatedTargets.has(p.id),
  }))

  const statusChanges = L.changeLog.filter(c => c.field === 'meta.status')
  const times = statusChanges.map(c => Date.parse(c.time)).sort((a, b) => a - b)
  let burst = 0
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] < 2000) burst++
  const resolved = L.validationIssues.filter(i => i.resolution).map(i => Date.parse(i.resolution.at))
  const show = v => v === null || v === undefined ? '—' : typeof v === 'string' ? clip(v, 80) : clip(JSON.stringify(v), 80)
  const log = L.changeLog.filter(c => !['meta.status', 'status', 'resolution'].includes(c.field)).slice(-40).reverse().map(c => ({
    seq: c.seq, time: c.time.slice(0, 16).replace('T', ' '), target: nameOf(c.target), field: c.field, before: show(c.before), after: show(c.after), reason: clip(c.reason, 90), origin: c.origin, proposal: c.proposal ?? '',
  }))

  const all = ['metrics', 'measures', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules'].flatMap(k => L[k])
  const templates = Object.entries(TEMPLATE_NAMES).map(([id, name]) => {
    const rules = [...L.scoringRules.filter(r => r.template === id), ...L.gradeRules.filter(g => g.machine?.template === id), ...L.payoutRules.filter(p => p.machine?.template === id)]
    const t = rules.reduce((acc, r) => {
      const x = tests.get(r.id) ?? { total: 0, executable: 0, passed: 0 }
      return { total: acc.total + x.total, executable: acc.executable + x.executable, passed: acc.passed + x.passed }
    }, { total: 0, executable: 0, passed: 0 })
    return { id, name, usedBy: rules.length, evaluator: EVALUATED.has(id), tests: t }
  }).filter(t => t.usedBy > 0)
  const testTotals = [...tests.values()].reduce((acc, x) => ({ total: acc.total + x.total, executable: acc.executable + x.executable, passed: acc.passed + x.passed }), { total: 0, executable: 0, passed: 0 })

  return {
    key: entry.dir.split('/')[1], label: entry.label, cities: entry.scope.values.join('、'), period: entry.period, range: `${entry.range.from} 至 ${entry.range.to}`,
    title: L.scheme.title, file: L.scheme.source.file, issuer: L.scheme.issuer, extractedBy: L.scheme.extractedBy, extractedAt: L.scheme.extractedAt.slice(0, 10),
    kpi: {
      objects: all.length, legacyConfirmed: all.filter(o => o.meta.status === 'confirmed').length, lowConf: all.filter(o => o.meta.confidence < 0.7).length,
      minConf: Math.min(...all.map(o => o.meta.confidence)),
      measures: L.measures.length, mapped: L.measures.filter(m => mapped.has(m.id)).length,
      tests: testTotals, issues: L.validationIssues.length,
      issuesSame: L.validationIssues.filter(i => i.resolution?.decision === i.suggestion).length,
      issuesOr: L.validationIssues.filter(i => /[，；]\s*或/.test(i.suggestion)).length,
      issueSpanSec: resolved.length ? (Math.max(...resolved) - Math.min(...resolved)) / 1000 : 0,
      statusChanges: statusChanges.length, statusBurst: burst,
      weightSum: L.scoringRules.filter(r => r.category === 'weight').reduce((s, r) => s + (r.weight ?? 0), 0),
      counts: { weight: items.filter(i => i.category === 'weight').length, adjust: items.filter(i => i.category === 'adjust').length, grade: items.filter(i => i.category === 'grade').length },
    },
    items, measures, issues, overrides, grades, payouts, deviations, log, templates,
    proposals: proposals.filter(p => p.versionId === entry.versionId).map(p => ({ id: p.id, status: p.status, reason: p.reason, conclusion: clip(p.conclusion, 220), changes: p.changes.length, createdAt: (p.createdAt ?? '').slice(0, 16).replace('T', ' ') })),
    blocks: Object.fromEntries([...usedBlocks].map(id => [id, { section: blocks.get(id).section ?? '', text: clip(blocks.get(id).text, 420) }])),
  }
}

const cities = index.map(buildCity)
const out = { source: 'data/library · dsa-metric-library/2', cities }
writeFileSync(join(here, 'prototype-data.json'), JSON.stringify(out))
console.log(cities.map(c => `${c.key}: ${c.items.length} items, ${c.issues.length} issues, ${c.deviations.length} deviations, ${Object.keys(c.blocks).length} blocks`).join('\n'))
