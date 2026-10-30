// 应用决策表的核心逻辑：对一个已读入内存的库就地应用整张决策表，返回报告。
// 不碰文件系统。命令行（apply-decisions.mjs）和宿主的决策提案流程（library-host 的干跑与应用）
// 共用它，所以两条路径对同一张表必然得到同一个库。
//
// 可以重复运行：改了决策表再应用一次，库会随之更新，只有真正变化的值才写进变更日志。
// 疑点按 location + original 片段匹配（忽略空白），不依赖疑点编号，所以同一张决策表
// 可以用于同一模板的其他城市。匹配不到、匹配到多条、或决策要改的对象不存在时，
// 报告里 ok 为 false，原因列在 report 里。
//
// 决策表里每条决策的字段
//   key、match{location, originalIncludes}、decision、rationale
//   confidence            决策落地后，疑点 refs 里各对象的置信度（多条决策引用同一对象时取最小值）
//   confidenceOverrides   个别对象的置信度
//   extraRefs             不在疑点 refs 里、但受这条决策影响的对象
//   appliesTo             只适用于这些城市（原文有这个疑点的城市）；其他城市跳过，不算匹配不到
//   notApplicable         {城市: 原因}：该城市原文没有这一条款，跳过
//   review                '需重审'：新月份复制决策表时，条款原文或所改对象的原文变了（reviewDiff 记着差异片段，
//                         reviewCities 记着是哪些城市变了；没有 reviewCities 就是全部城市）。这样的决策不应用，
//                         对应疑点保持 open，库保持 draft；重审后（提案应用，或手动删掉 review）才生效
//   patches               对象修改：
//     {op: 'set',    target, path, value}         path 用点分隔，`名[键=值]` 选数组元素
//     {op: 'set',    target, path, valueFromScheme, join?}   值取自本库 scheme 的字段（各城市不同时用），数组可按 join 连接
//     {op: 'append', target, path, value}         在文字字段末尾追加（已包含则跳过）
//     {op: 'copy',   target, path, from{target, path}}
//     {op: 'addObject', kind, value, sourceTextIncludes[]}   新增对象，原文引用按文字在 sourceBlocks 里找
//
// 决策表顶层的 parameters（和 decisions 并列）：方案原文里写明的数（天数、单价、系数），不是对疑点的解释。
//   {key, title, target, path, fromSource: {pattern, scale?}}
//   每次应用都从本城市库里 target 对象引用的原文块（meta.source）重新读：原文去掉空白后用 pattern 匹配，
//   第一个捕获组是数，乘以 scale（默认 1）。几处原文都写了这个数时必须一致。引擎只读这些字段，没有内置默认值
//   （engine/src/params.ts）。对象不存在时跳过（本城市没有这条规则）；对象在、原文里读不到数或读到的数不一致时
//   报告 missing，ok 为 false。新月份原文里的数变了，重新应用就跟着变；格式变了读不到，就在这里报出来。
//
// 决策表顶层的 engineBindings：{target, set: {字段: 值}}，引擎按这些字段（覆盖规则和评级规则的 kind、计分规则的
//   violation / worstRatioRanked / groundPromotionGate 标记）找要特别执行的对象，不按 id（engine/src/executors.ts）。
//   每次应用都写入，对象不存在时跳过。
import { formulaDisplay } from './formula-display.mjs'

export const KINDS = ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules']
const norm = text => (text ?? '').replace(/\s+/g, '')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** Split `a.b[name=排名区域].c` into steps: a key, or a key plus an array selector. */
function steps(path) {
  return path.split('.').map(part => {
    const m = /^([^[\]]+)(?:\[([^=\]]+)=([^\]]+)\])?$/.exec(part)
    if (!m) throw new Error(`路径写法不对：${path}`)
    return { key: m[1], select: m[2] ? { field: m[2], value: m[3] } : null }
  })
}

function walk(obj, path, create) {
  let node = obj
  const list = steps(path)
  for (let i = 0; i < list.length; i++) {
    const { key, select } = list[i]
    const last = i === list.length - 1 && !select
    if (last) return { holder: node, key }
    if (node[key] === undefined) {
      if (!create) return null
      node[key] = {}
    }
    node = node[key]
    if (select) {
      const found = Array.isArray(node) ? node.find(item => String(item[select.field]) === select.value) : undefined
      if (!found) throw new Error(`找不到 ${path} 里的 [${select.field}=${select.value}]`)
      node = found
      if (i === list.length - 1) throw new Error(`路径不能以数组选择结束：${path}`)
    }
  }
  return null
}

const get = (obj, path) => { const at = walk(obj, path, false); return at ? at.holder[at.key] : undefined }
const set = (obj, path, value) => { const at = walk(obj, path, true); at.holder[at.key] = value }
/** Read and write a patch path (`a.b[name=x].c`) on an object: the decision-impact script applies alternatives with them. */
export { get as getPath, set as setPath }

/** Whether a decision-table parameter is well formed. Returns the problem, or null. */
export function parameterProblem(parameter) {
  if (parameter === null || typeof parameter !== 'object') return '方案参数必须是对象'
  const missing = ['key', 'target', 'path', 'fromSource'].find(f => parameter[f] === undefined || parameter[f] === null || parameter[f] === '')
  if (missing) return `方案参数缺少 ${missing}`
  if (typeof parameter.fromSource.pattern !== 'string' || !parameter.fromSource.pattern) return `方案参数 ${parameter.key} 的 fromSource 需要 pattern`
  try { new RegExp(parameter.fromSource.pattern) } catch (error) { return `方案参数 ${parameter.key} 的 pattern 不是正则：${error.message}` }
  if (parameter.fromSource.scale !== undefined && typeof parameter.fromSource.scale !== 'number') return `方案参数 ${parameter.key} 的 scale 必须是数`
  return null
}

/**
 * Read a decision-table parameter from the source blocks its target object cites.
 * @returns {{absent: true} | {value: number, blocks: string[]} | {error: string}} absent when the library has no such object.
 */
export function readParameter(lib, parameter) {
  const object = KINDS.flatMap(kind => lib[kind] ?? []).find(o => o.id === parameter.target)
  if (!object) return { absent: true }
  const cited = new Set(object.meta?.source ?? [])
  const blocks = (lib.sourceBlocks ?? []).filter(b => cited.has(b.id))
  const pattern = new RegExp(parameter.fromSource.pattern, 'g')
  const found = []
  for (const block of blocks) {
    for (const m of norm(block.text).matchAll(pattern)) found.push({ block: block.id, value: Number(m[1]) * (parameter.fromSource.scale ?? 1) })
  }
  const values = [...new Set(found.map(f => f.value))]
  if (!found.length) return { error: `${parameter.key}：${parameter.target} 引用的原文（${[...cited].join('、') || '无'}）里读不到 /${parameter.fromSource.pattern}/` }
  if (values.some(v => !Number.isFinite(v))) return { error: `${parameter.key}：原文里读到的不是数` }
  if (values.length > 1) return { error: `${parameter.key}：原文里几处的数不一致（${found.map(f => `${f.block}=${f.value}`).join('、')}）` }
  return { value: values[0], blocks: [...new Set(found.map(f => f.block))] }
}

/** Whether a patch op is well formed (shape only; targets are checked when applied). Returns the problem, or null. */
export function patchProblem(patch) {
  if (patch === null || typeof patch !== 'object') return '修改必须是对象'
  const needs = (...fields) => fields.find(f => patch[f] === undefined || patch[f] === null || patch[f] === '')
  if (patch.op === 'addObject') {
    const missing = needs('kind', 'value', 'sourceTextIncludes')
    if (missing) return `addObject 缺少 ${missing}`
    if (!KINDS.includes(patch.kind)) return `addObject 的 kind 必须是 ${KINDS.join('、')} 之一`
    if (!Array.isArray(patch.sourceTextIncludes) || !patch.sourceTextIncludes.length) return 'addObject 的 sourceTextIncludes 必须是非空数组'
    if (!patch.value?.id) return 'addObject 的 value 必须有 id'
    return null
  }
  if (patch.op === 'set') {
    const missing = patch.value === undefined && !patch.valueFromScheme ? 'value' : needs('target', 'path')
    return missing ? `set 缺少 ${missing}` : null
  }
  if (patch.op === 'append') {
    const missing = needs('target', 'path', 'value')
    return missing ? `append 缺少 ${missing}` : null
  }
  if (patch.op === 'copy') {
    const missing = needs('target', 'path', 'from')
    if (missing) return `copy 缺少 ${missing}`
    return patch.from.target && patch.from.path ? null : 'copy 的 from 需要 target 和 path'
  }
  return `未知的修改类型：${patch.op}`
}

/**
 * Apply a decision table to a library in place.
 * @param options.lib - parsed library.json; mutated.
 * @param options.table - parsed decision table.
 * @param options.now - ISO time stamped on the change log entries of this run.
 * @param options.reasonSuffix - appended to the reason of every change log entry (a proposal id, say).
 * @returns {{ok: boolean, report, open, applied, newChanges}} `ok` is false when a decision found no issue, found several, or targets a missing object.
 */
export function applyDecisions({ lib, table, now = new Date().toISOString(), reasonSuffix = '', period = table.period }) {
  const objects = () => [...KINDS.flatMap(kind => lib[kind]), ...(lib.aggregation ? [lib.aggregation] : [])]
  const byId = id => objects().find(o => o.id === id)

  let seq = lib.changeLog.at(-1)?.seq ?? 0
  function record(target, field, before, after, reason) {
    if (same(before ?? null, after ?? null)) return
    lib.changeLog.push({ seq: ++seq, time: now, target, field, before: before ?? null, after, reason: `${reason}${reasonSuffix}`, origin: table.decidedBy, authorizedBy: table.authorizedBy })
  }

  const report = { applied: [], unmatched: [], ambiguous: [], missing: [], notApplicable: [], needsReview: [], parameters: [] }
  const city = lib.scheme.versionId?.split(':')[1]
  const decided = new Map()

  // Scheme numbers first: read again from this city's source text on every run.
  for (const parameter of table.parameters ?? []) {
    const problem = parameterProblem(parameter)
    if (problem) throw new Error(problem)
    const read = readParameter(lib, parameter)
    if (read.absent) continue
    if (read.error) { report.missing.push(read.error); continue }
    const target = byId(parameter.target)
    const before = structuredClone(get(target, parameter.path))
    set(target, parameter.path, read.value)
    record(parameter.target, parameter.path, before, read.value, `方案参数 ${parameter.key}：取自原文 ${read.blocks.join('、')}`)
    report.parameters.push({ key: parameter.key, target: parameter.target, path: parameter.path, value: read.value, before: before ?? null })
  }

  function applyPatch(patch, decision, issue, reason) {
    const problem = patchProblem(patch)
    if (problem) throw new Error(`${decision.key}：${problem}`)
    if (patch.op === 'addObject') {
      const sources = lib.sourceBlocks.filter(b => patch.sourceTextIncludes.some(s => norm(b.text).includes(norm(s)))).map(b => b.id)
      if (!sources.length) { report.missing.push(`${decision.key}：新对象 ${patch.value.id} 找不到原文引用`); return }
      const existing = byId(patch.value.id)
      if (existing) {
        for (const [field, value] of Object.entries(patch.value)) {
          if (!same(existing[field], value)) { record(patch.value.id, field, existing[field], value, reason); existing[field] = structuredClone(value) }
        }
      } else {
        lib[patch.kind].push({ ...structuredClone(patch.value), meta: { source: sources, confidence: decision.confidence, status: 'pending' } })
        record(patch.value.id, '*', null, 'added', reason)
      }
      if (!issue.refs.includes(patch.value.id)) issue.refs.push(patch.value.id)
      return
    }
    const target = byId(patch.target)
    if (!target) { report.missing.push(`${decision.key}：对象 ${patch.target} 不存在`); return }
    const before = structuredClone(get(target, patch.path))
    let after
    if (patch.op === 'set' && patch.valueFromScheme) {
      // A value that differs per city, read from the library's own scheme (e.g. scope.values), optionally joined.
      const value = get(lib.scheme, patch.valueFromScheme)
      if (value === undefined) { report.missing.push(`${decision.key}：scheme.${patch.valueFromScheme} 不存在`); return }
      after = patch.join && Array.isArray(value) ? value.join(patch.join) : structuredClone(value)
    } else if (patch.op === 'set') after = structuredClone(patch.value)
    else if (patch.op === 'copy') {
      const source = byId(patch.from.target)
      if (!source) { report.missing.push(`${decision.key}：对象 ${patch.from.target} 不存在`); return }
      after = structuredClone(get(source, patch.from.path))
    } else if (patch.op === 'append') {
      if ((before ?? '').includes(patch.value)) return
      after = before ? `${before}${/[。；]$/.test(before) ? '' : '。'}${patch.value}` : patch.value
    } else throw new Error(`未知的修改类型：${patch.op}`)
    set(target, patch.path, after)
    record(patch.target, patch.path, before, after, reason)
  }

  for (const decision of table.decisions) {
    // appliesTo limits a decision to the cities whose scheme has the issue; notApplicable names cities whose scheme lacks the clause.
    const skip = decision.notApplicable?.[city] ?? (decision.appliesTo && !decision.appliesTo.includes(city) ? '不适用于本城市' : null)
    if (skip) { report.notApplicable.push(`${decision.key}：${skip}`); continue }
    if (decision.review === '需重审' && (!decision.reviewCities || decision.reviewCities.includes(city))) { report.needsReview.push(decision.key); continue }
    const hits = lib.validationIssues.filter(i => norm(i.location) === norm(decision.match.location) && norm(i.original).includes(norm(decision.match.originalIncludes)))
    if (hits.length === 0) { report.unmatched.push(decision.key); continue }
    if (hits.length > 1) { report.ambiguous.push(`${decision.key}：#${hits.map(h => h.id).join('、#')}`); continue }
    const issue = hits[0]
    const reason = `代确认疑点 #${issue.id}（${decision.key}）`
    for (const patch of decision.patches ?? []) applyPatch(patch, decision, issue, reason)

    const resolution = { by: table.decidedBy, authorizedBy: table.authorizedBy, at: now, decisionKey: decision.key, decision: decision.decision, rationale: decision.rationale, provisional: true }
    const unchanged = issue.status === 'resolved' && same({ ...issue.resolution, at: null }, { ...resolution, at: null })
    if (!unchanged) {
      record(`validationIssues[${issue.id}]`, 'resolution', issue.resolution ?? null, resolution, reason)
      issue.status = 'resolved'
      issue.resolution = resolution
    }
    for (const id of [...issue.refs, ...(decision.extraRefs ?? [])]) {
      const value = decision.confidenceOverrides?.[id] ?? decision.confidence
      decided.set(id, Math.min(decided.get(id) ?? 1, value))
    }
    report.applied.push(`#${issue.id} ${decision.key}`)
  }

  // Engine bindings: the kind / marks the engine dispatches on (engine/src/executors.ts), written on every run, after the decisions (they may add objects).
  for (const binding of table.engineBindings ?? []) {
    const target = byId(binding.target)
    if (!target) continue
    for (const [field, value] of Object.entries(binding.set)) {
      if (same(target[field], value)) continue
      record(binding.target, field, target[field], value, '引擎分派字段（决策表 engineBindings）')
      target[field] = structuredClone(value)
    }
  }

  // Displayed formulas always follow the formula trees, including any the decisions changed.
  const nameOf = id => byId(id)?.name ?? id
  for (const metric of lib.metrics.filter(m => m.formula?.ast)) {
    const display = formulaDisplay(metric.formula.ast, nameOf)
    if (display !== metric.formula.display) { record(metric.id, 'formula.display', metric.formula.display, display, '公式树变化后重新生成展示式'); metric.formula.display = display }
  }

  for (const [id, value] of decided) {
    const object = byId(id)
    if (!object) { report.missing.push(`置信度：对象 ${id} 不存在`); continue }
    if (object.meta.confidence !== value) { record(id, 'meta.confidence', object.meta.confidence, value, '按代确认决策重新评估'); object.meta.confidence = value }
  }

  // 有决策等着重审、或决策对不上疑点时，库还没有定论：对象保持 pending，不整体确认
  const clean = !report.needsReview.length && !report.unmatched.length && !report.ambiguous.length && !report.missing.length
  const pending = !clean ? [] : objects().filter(o => o.meta.status !== 'confirmed')
  for (const object of pending) object.meta.status = 'confirmed'
  if (pending.length) record('*', 'meta.status', 'pending', 'confirmed', `用户授权由助手代为确认全部对象（${pending.length} 个）。${table.note}`)

  const open = lib.validationIssues.filter(i => i.status !== 'resolved')
  const ok = !report.unmatched.length && !report.ambiguous.length && !report.missing.length
  if (!open.length && ok) {
    if (lib.scheme.state !== 'current') { record(lib.scheme.versionId, 'state', lib.scheme.state, 'current', '全部疑点已代确认'); lib.scheme.state = 'current' }
    const confirmation = { by: table.decidedBy, authorizedBy: table.authorizedBy, authorizedAt: table.authorizedAt, decisions: `data/library/decisions/${period}.json`, provisional: true, note: table.note }
    if (!same(lib.scheme.confirmation, confirmation)) lib.scheme.confirmation = confirmation
  }

  return { ok, report, open, applied: report.applied.length, newChanges: lib.changeLog.filter(c => c.time === now).length }
}
