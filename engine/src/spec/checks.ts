// Content-free checks for an assessment spec (docs/scheme-build.md section 4).
// Addresses, quotes, numeric literals, coverage, executability and outline consistency.
// Nothing in this file names a scheme, a metric, or a threshold.

import { shapeCheck } from './shape.ts'
import { exprNames, parseExpr } from './expr.ts'
import type { ExprAst } from './expr.ts'
import { runSpec, runTestCases } from './run.ts'
import type {
  AssessmentSpec,
  SchemeTree,
  SpecCheckError,
  SpecMissing,
  SpecOutline,
  SpecRunInput,
  SpecRunResult,
} from './types.ts'

const OBJECT_COUNT = 30
const CAP = 50

const ADDRESS = /^b(\d+)(?:r(\d+)c(\d+)|i(\d+))?(?:_\d+)?$/

const DAY_FNS = new Set(['sum_days', 'count_days', 'avg_days', 'min_days', 'max_days'])
const GROUP_FNS = new Set([
  'group_sum', 'group_count', 'group_avg', 'group_min', 'group_max',
  'rank', 'cum_before', 'share_rank', 'apportion',
])
const BUILTIN_NAMES = new Set(['period.start', 'period.end', 'period.days', 'date'])
const OVERS = new Set(['entity', 'day', 'all'])

type CheckId = SpecCheckError['check']

interface Citation {
  path: string
  address: string
}

interface ResolvedUnit {
  address: string
  text: string
}

function err(check: CheckId, path: string, message: string, hint: string): SpecCheckError {
  return { check, path, message, hint }
}

/** Drop whitespace. Quotes are compared this way; a line break from the parse is not a different character. */
function norm(text: string): string {
  return (text ?? '').replace(/[\s\u3000\u00a0]+/gu, '')
}

function roundNum(value: number): number {
  if (!Number.isFinite(value)) return value
  const rounded = Number(value.toPrecision(12))
  return Object.is(rounded, -0) ? 0 : rounded
}

function showNum(value: number): string {
  return String(roundNum(value))
}

/** Fullwidth digits, percent sign, decimal point and minus, then thousands separators. */
function canonicalize(text: string): string {
  let t = (text ?? '')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xff10 + 0x30))
    .replace(/．/g, '.')
    .replace(/％/g, '%')
    .replace(/[−－–]/g, '-')
  t = norm(t).replace(/(\d)(?:PP|pp|pct|个百分点)/g, '$1%')
  let prev = ''
  while (prev !== t) {
    prev = t
    t = t.replace(/(\d)[,，](?=\d{3}(?:\D|$))/g, '$1')
  }
  return t
}

/** Every number written in a text. A percentage contributes both the face value and the fraction. */
function numbersIn(text: string): number[] {
  const out: number[] = []
  for (const match of canonicalize(text).matchAll(/-?\d+(?:\.\d+)?%?/g)) {
    const raw = match[0]
    const percent = raw.endsWith('%')
    const face = Number(percent ? raw.slice(0, -1) : raw)
    if (!Number.isFinite(face)) continue
    if (percent) out.push(roundNum(face), roundNum(face / 100))
    else out.push(face)
  }
  return out
}

/** A unit whose whole text is one number (optional percent), after the same folding as numbersIn. */
function pureNumber(text: string): number | null {
  const match = /^(-?\d+(?:\.\d+)?)(%)?$/.exec(canonicalize(text))
  if (!match) return null
  const face = Number(match[1])
  if (!Number.isFinite(face)) return null
  return match[2] ? roundNum(face / 100) : roundNum(face)
}

function isTocHeading(text: string | undefined): boolean {
  const folded = norm(text ?? '').replace(/[：:.．]+$/u, '')
  return folded === '目录'
}

/** Block indexes that sit under a heading whose text is 目录, until the next heading of the same or higher level. */
function tocBlocks(tree: SchemeTree): Set<number> {
  const skip = new Set<number>()
  const blocks = tree.blocks ?? []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (!block || block.kind !== 'heading' || !isTocHeading(block.text)) continue
    const level = block.level ?? 1
    for (let j = i + 1; j < blocks.length; j++) {
      const next = blocks[j]
      if (next?.kind === 'heading' && (next.level ?? 1) <= level) break
      skip.add(j)
    }
  }
  return skip
}

function resolve(tree: SchemeTree, address: string): string | undefined {
  const match = ADDRESS.exec(address)
  if (!match) return undefined
  const block = tree.blocks?.[Number(match[1])]
  if (!block) return undefined
  if (match[2] !== undefined) {
    if (block.kind !== 'table') return undefined
    return block.cells?.find((cell) => cell.r === Number(match[2]) && cell.c === Number(match[3]))?.text
  }
  if (match[4] !== undefined) {
    if (block.kind !== 'list') return undefined
    return block.items?.[Number(match[4])]?.text
  }
  if (block.kind === 'list') return (block.items ?? []).map((item) => item.text).join('\n')
  if (block.kind === 'table') return (block.cells ?? []).map((cell) => cell.text).join('\n')
  return block.text
}

interface Unit {
  address: string
  kind: 'paragraph' | 'cell' | 'item'
}

function units(tree: SchemeTree): Unit[] {
  const skip = tocBlocks(tree)
  const out: Unit[] = []
  const blocks = tree.blocks ?? []
  for (let i = 0; i < blocks.length; i++) {
    if (skip.has(i)) continue
    const block = blocks[i]
    if (!block) continue
    if (block.kind === 'heading') {
      if (isTocHeading(block.text)) continue
      // A heading with nothing under it is a numbered clause (the parser marks "(3)考核剔除规则：…" as a heading), not a title.
      let next = i + 1
      while (next < blocks.length && skip.has(next)) next++
      const after = blocks[next]
      if (!after || (after.kind === 'heading' && (after.level ?? 1) <= (block.level ?? 1))) out.push({ address: `b${i}`, kind: 'paragraph' })
      continue
    }
    if (block.kind === 'table') {
      for (const cell of block.cells ?? []) out.push({ address: `b${i}r${cell.r}c${cell.c}`, kind: 'cell' })
    } else if (block.kind === 'list') {
      ;(block.items ?? []).forEach((_, j) => out.push({ address: `b${i}i${j}`, kind: 'item' }))
    } else if (block.kind === 'paragraph') {
      out.push({ address: `b${i}`, kind: 'paragraph' })
    }
  }
  return out
}

function baseAddress(address: string): string {
  return address.replace(/_\d+$/, '')
}

function parentAddress(address: string): string | null {
  const match = /^b(\d+)(r\d+c\d+|i\d+)$/.exec(address)
  return match ? `b${match[1]}` : null
}

/** 按文档顺序排地址：块号、行或项、列。字符串序会把 b101 排到 b7 前面。 */
function compareAddress(a: string, b: string): number {
  const key = (address: string): [number, number, number] => {
    const match = /^b(\d+)(?:r(\d+)c(\d+)|i(\d+))?/.exec(address)
    if (!match) return [Number.MAX_SAFE_INTEGER, 0, 0]
    const block = Number(match[1])
    const mid = match[2] !== undefined ? Number(match[2]) : match[4] !== undefined ? Number(match[4]) : -1
    const last = match[3] !== undefined ? Number(match[3]) : -1
    return [block, mid, last]
  }
  const [ab, am, al] = key(a)
  const [bb, bm, bl] = key(b)
  return ab - bb || am - bm || al - bl
}

function covers(cited: Set<string>, address: string): boolean {
  if (cited.has(address)) return true
  const parent = parentAddress(address)
  return parent !== null && cited.has(parent)
}

function pushSources(out: Citation[], path: string, source: unknown): void {
  if (!Array.isArray(source)) return
  source.forEach((address, index) => {
    out.push({ path: `${path}[${index}]`, address: typeof address === 'string' ? address : '' })
  })
}

function pushMeta(out: Citation[], path: string, meta: { source?: unknown } | undefined): void {
  pushSources(out, `${path}.meta.source`, meta?.source)
}

function outlineCitations(outline: SpecOutline | undefined): Citation[] {
  if (!outline) return []
  const out: Citation[] = []
  ;(outline.items ?? []).forEach((item, index) => pushSources(out, `outline.items[${index}].source`, item.source))
  ;(outline.exceptions ?? []).forEach((item, index) => pushSources(out, `outline.exceptions[${index}].source`, item.source))
  pushSources(out, 'outline.total.source', outline.total?.source)
  pushSources(out, 'outline.grade.source', outline.grade?.source)
  pushSources(out, 'outline.payout.source', outline.payout?.source)
  ;(outline.changesFromPrevious ?? []).forEach((item, index) => {
    pushSources(out, `outline.changesFromPrevious[${index}].source`, item.source)
  })
  return out
}

function citationsOf(spec: AssessmentSpec, section: string): Citation[] {
  switch (section) {
    case 'outline':
      return outlineCitations(spec.outline)
    case 'entity': {
      const out: Citation[] = []
      pushMeta(out, 'entity', spec.entity?.meta)
      ;(spec.entity?.attributes ?? []).forEach((attr, index) => pushMeta(out, `entity.attributes[${index}]`, attr.meta))
      return out
    }
    case 'inputs': {
      const out: Citation[] = []
      ;(spec.inputs?.measures ?? []).forEach((row, index) => pushMeta(out, `inputs.measures[${index}]`, row.meta))
      ;(spec.inputs?.params ?? []).forEach((row, index) => pushMeta(out, `inputs.params[${index}]`, row.meta))
      ;(spec.inputs?.facts ?? []).forEach((row, index) => pushMeta(out, `inputs.facts[${index}]`, row.meta))
      return out
    }
    case 'nodes': {
      const out: Citation[] = []
      ;(spec.nodes ?? []).forEach((node, index) => pushMeta(out, `nodes[${index}]`, node.meta))
      return out
    }
    case 'testCases': {
      const out: Citation[] = []
      ;(spec.testCases ?? []).forEach((row, index) => pushMeta(out, `testCases[${index}]`, row.meta))
      return out
    }
    case 'notInvolved':
      return (spec.notInvolved ?? []).map((row, index) => ({
        path: `notInvolved[${index}].source`,
        address: typeof row?.source === 'string' ? row.source : '',
      }))
    default:
      return []
  }
}

const SOURCE_SECTIONS = ['outline', 'entity', 'inputs', 'nodes', 'testCases', 'notInvolved']

function selected(opts?: { sections?: string[] }): Set<string> | null {
  if (!opts || !opts.sections) return null
  return new Set(opts.sections)
}

function wants(sections: Set<string> | null, name: string): boolean {
  return sections === null || sections.has(name)
}

function addressError(path: string, address: string): SpecCheckError {
  const hint = '改成 read 返回的 address（b<块>、b<块>r<行>c<列> 或 b<块>i<项>），不要用读取时的条目序号；只引用其中一段时在后面加 _<序号>'
  if (!address || !ADDRESS.test(address)) {
    return err('C1', path, `地址「${address || '空'}」不是原文地址`, hint)
  }
  return err('C1', path, `地址「${address}」在原文里定位不到`, hint)
}

function checkC1(spec: AssessmentSpec, tree: SchemeTree, sections: Set<string> | null): SpecCheckError[] {
  const errors: SpecCheckError[] = []
  const citations: Citation[] = []
  for (const section of SOURCE_SECTIONS) {
    if (!wants(sections, section)) continue
    citations.push(...citationsOf(spec, section))
  }
  const cited = new Set<string>()
  for (const citation of citations) {
    if (resolve(tree, citation.address) === undefined) errors.push(addressError(citation.path, citation.address))
    else cited.add(baseAddress(citation.address))
  }
  const blocks = spec.sourceBlocks ?? []
  const seen = new Set<string>()
  const checkAllBlocks = sections === null || sections.has('sourceBlocks')
  blocks.forEach((block, index) => {
    const id = typeof block?.id === 'string' ? block.id : ''
    if (!checkAllBlocks && !cited.has(baseAddress(id))) return
    if (seen.has(id)) {
      errors.push(err('C1', `sourceBlocks[${index}].id`, `原文登记「${id}」重复了`, '同一个地址只保留一条，片段用不同的 _序号'))
    }
    seen.add(id)
    const text = resolve(tree, id)
    if (text === undefined) {
      errors.push(addressError(`sourceBlocks[${index}].id`, id))
      return
    }
    const quote = norm(block.text ?? '')
    const whole = norm(text)
    const fragment = /_\d+$/.test(id)
    if (fragment) {
      if (!quote) {
        errors.push(err('C1', `sourceBlocks[${index}].text`, `片段「${id}」的引文是空的`, '写上原文里连续的一段，或改成整段引用并去掉 _序号'))
      } else if (!whole.includes(quote)) {
        errors.push(err('C1', `sourceBlocks[${index}].text`, `片段「${id}」的引文不是该地址原文里的连续一段`, '按原文抄这一段，空白可以不同，字不能改'))
      }
      return
    }
    if (quote !== whole) {
      errors.push(err('C1', `sourceBlocks[${index}].text`, `「${id}」的引文和原文整段不一致`, '没有 _序号 的地址要抄下该单元的整段原文，空白可以不同；只引用一段时改成带 _序号 的地址'))
    }
  })
  return errors
}

function literalNumbers(ast: ExprAst): number[] {
  const out: number[] = []
  const walk = (node: ExprAst, negate: boolean): void => {
    switch (node.type) {
      case 'num':
        out.push(negate ? -node.value : node.value)
        return
      case 'unary':
        walk(node.arg, node.op === 'neg' ? !negate : false)
        return
      case 'binary':
        walk(node.left, false)
        walk(node.right, false)
        return
      case 'call':
        node.args.forEach((arg) => walk(arg, false))
        return
      case 'list':
        node.items.forEach((item) => walk(item, false))
        return
      case 'points':
        node.items.forEach((point) => {
          walk(point.x, false)
          walk(point.y, false)
        })
        return
      case 'map':
        node.entries.forEach((entry) => walk(entry.value, false))
        return
      default:
        return
    }
  }
  walk(ast, false)
  return out
}

function caseNumbers(spec: AssessmentSpec): Set<number> {
  const found = new Set<number>()
  const add = (value: unknown): void => {
    if (typeof value === 'number' && Number.isFinite(value)) found.add(roundNum(value))
    else if (Array.isArray(value)) value.forEach(add)
    else if (value && typeof value === 'object') Object.values(value as Record<string, unknown>).forEach(add)
  }
  for (const row of spec.testCases ?? []) {
    add(row.inputs)
    add(row.expected)
    add(row.tolerance)
    add(row.entities)
  }
  return found
}

function exemptNumber(value: number, cases: Set<number>): boolean {
  const rounded = roundNum(value)
  return rounded === 0 || rounded === 1 || rounded === 100 || cases.has(rounded)
}

function sourceNumberSet(tree: SchemeTree, sources: string[] | undefined): Set<number> {
  const found = new Set<number>()
  for (const address of sources ?? []) {
    const text = resolve(tree, address)
    if (text === undefined) continue
    for (const value of numbersIn(text)) found.add(roundNum(Math.abs(value)))
  }
  return found
}

function missingConstants(values: number[], have: Set<number>, cases: Set<number>): number[] {
  const seen = new Set<number>()
  const missing: number[] = []
  for (const value of values) {
    const rounded = roundNum(value)
    if (seen.has(rounded) || exemptNumber(Math.abs(rounded), cases) || have.has(Math.abs(rounded))) continue
    seen.add(rounded)
    missing.push(rounded)
  }
  return missing
}

const NUMBER_HINT = '把这项的 meta.source 改成写着这个数的原文地址（不要把数字改写成别的算式来绕过核对，那会被当成编造）。百分数（带 % 或写作 PP、个百分点的，面值和除以 100 都算）、千分位和全角数字都算出现过，正负号不比（下调、扣分等方向写在文字里）；0、1、100，以及任何一个用例里写过的数，不用在原文里找'

function checkC2(spec: AssessmentSpec, tree: SchemeTree, sections: Set<string> | null): SpecCheckError[] {
  const errors: SpecCheckError[] = []
  const cases = caseNumbers(spec)
  if (wants(sections, 'nodes')) {
    ;(spec.nodes ?? []).forEach((node, index) => {
      const parsed = parseExpr(node.expr ?? '')
      if (!parsed.ok) return
      const have = sourceNumberSet(tree, node.meta?.source)
      for (const value of missingConstants(literalNumbers(parsed.ast), have, cases)) {
        errors.push(err('C2', `nodes[${index}].expr`, `表达式里的数字 ${showNum(value)} 在该节点引用的原文里找不到`, NUMBER_HINT))
      }
    })
  }
  if (wants(sections, 'inputs')) {
    ;(spec.inputs?.params ?? []).forEach((param, index) => {
      const have = sourceNumberSet(tree, param.meta?.source)
      const values = paramLiteralNumbers(param.value)
      for (const value of missingConstants(values.map((item) => item.value), have, cases)) {
        const at = values.find((item) => roundNum(item.value) === value)
        errors.push(err('C2', `inputs.params[${index}].value${at?.suffix ?? ''}`, `参数里的数字 ${showNum(value)} 在该参数引用的原文里找不到`, NUMBER_HINT))
      }
    })
  }
  return errors
}

function paramLiteralNumbers(value: unknown): Array<{ value: number; suffix: string }> {
  const out: Array<{ value: number; suffix: string }> = []
  const walk = (current: unknown, suffix: string): void => {
    if (typeof current === 'number' && Number.isFinite(current)) out.push({ value: current, suffix })
    else if (typeof current === 'string') {
      for (const found of numbersIn(current)) out.push({ value: found, suffix })
    } else if (current && typeof current === 'object' && 'map' in current) {
      const map = (current as { map?: unknown }).map
      if (!map || typeof map !== 'object') return
      for (const [key, item] of Object.entries(map as Record<string, unknown>)) walk(item, `${suffix}.map.${key}`)
    }
  }
  walk(value, '')
  return out
}

const KIND_LABEL: Record<Unit['kind'], string> = {
  paragraph: '段落',
  cell: '表格单元格',
  item: '列表项',
}

function checkC3(spec: AssessmentSpec, tree: SchemeTree): SpecCheckError[] {
  const errors: SpecCheckError[] = []
  const cited = new Set<string>()
  const note = (address: string | undefined): void => {
    if (!address) return
    cited.add(baseAddress(address))
  }
  // The outline only summarizes: a unit counts as handled when a calculation object cites it, an issue refers to it,
  // or notInvolved gives a reason.
  for (const section of SOURCE_SECTIONS) {
    if (section === 'notInvolved' || section === 'outline') continue
    for (const citation of citationsOf(spec, section)) note(citation.address)
  }
  for (const issue of (spec.validationIssues ?? []) as Array<{ refs?: unknown } | null>) for (const ref of Array.isArray(issue?.refs) ? issue.refs : []) if (typeof ref === 'string') note(ref)
  ;(spec.notInvolved ?? []).forEach((row, index) => {
    const address = typeof row?.source === 'string' ? row.source : ''
    const reason = typeof row?.reason === 'string' ? row.reason.trim() : ''
    if (!reason) {
      errors.push(err('C3', `notInvolved[${index}].reason`, `不参与计算的「${address || '空地址'}」没有写理由`, '写上这条原文为什么不参与计算；空理由不算覆盖'))
      return
    }
    if (resolve(tree, address) === undefined) return
    note(address)
    // A heading marks its whole section as not involved: every block up to the next heading of the same or a higher level.
    const m = /^b(\d+)$/.exec(address)
    const start = m ? Number(m[1]) : -1
    const head = start >= 0 ? tree.blocks[start] : undefined
    if (head?.kind === 'heading') {
      for (let i = start + 1; i < tree.blocks.length; i++) {
        const block = tree.blocks[i]!
        if (block.kind === 'heading' && block.level <= head.level) break
        note(`b${i}`)
      }
    }
  })
  const uncovered = units(tree).filter((unit) => !covers(cited, unit.address))
  uncovered.sort((a, b) => compareAddress(a.address, b.address))
  const CELL_HINT = '表格单元格：每一行的项目名、分值、各档阈值格写进实现这一行的节点或参数的 meta.source；表头、空格、“-”格在 notInvolved 里逐格写理由（整张表都不参与计算时才写表的地址）。'
  for (const unit of uncovered) {
    errors.push(err(
      'C3',
      'notInvolved',
      `原文${KIND_LABEL[unit.kind]} ${unit.address} 没有被引用，也没有在 notInvolved 里写理由`,
      `${unit.kind === 'cell' ? CELL_HINT : ''}这条原文要落到计算里：在实现它的度量、参数、事实、属性或节点的 meta.source 里加上 ${unit.address}（只写进大纲不算）；实现不了的开疑点并在 refs 里写它；确实不参与计算的在 notInvolved 里增加 { "source": "${unit.address}", "reason": "…" }，整节都不参与时写这一节标题的地址，一条盖住整节。下面有内容的标题和目录不用覆盖`,
    ))
  }
  return errors
}

function declaredNames(spec: AssessmentSpec): Set<string> {
  const names = new Set<string>(BUILTIN_NAMES)
  for (const node of spec.nodes ?? []) names.add(node.id)
  for (const row of spec.inputs?.measures ?? []) names.add(row.id)
  for (const row of spec.inputs?.params ?? []) names.add(row.id)
  for (const row of spec.inputs?.facts ?? []) names.add(row.id)
  for (const attr of spec.entity?.attributes ?? []) names.add(attr.id)
  for (const scale of spec.scales ?? []) names.add(scale.id)
  return names
}

function walkCalls(ast: ExprAst, visit: (name: string, args: ExprAst[]) => void): void {
  switch (ast.type) {
    case 'unary':
      walkCalls(ast.arg, visit)
      return
    case 'binary':
      walkCalls(ast.left, visit)
      walkCalls(ast.right, visit)
      return
    case 'list':
      ast.items.forEach((item) => walkCalls(item, visit))
      return
    case 'points':
      ast.items.forEach((point) => {
        walkCalls(point.x, visit)
        walkCalls(point.y, visit)
      })
      return
    case 'map':
      ast.entries.forEach((entry) => walkCalls(entry.value, visit))
      return
    case 'call':
      visit(ast.name, ast.args)
      ast.args.forEach((arg) => walkCalls(arg, visit))
      return
    default:
      return
  }
}

/** Names read as current values. prev's argument, a group `by`, and a scale name are not edges. */
function valueDeps(ast: ExprAst): string[] {
  switch (ast.type) {
    case 'name':
      return [ast.name]
    case 'unary':
      return valueDeps(ast.arg)
    case 'binary':
      return valueDeps(ast.left).concat(valueDeps(ast.right))
    case 'list':
      return ast.items.flatMap(valueDeps)
    case 'points':
      return ast.items.flatMap((point) => valueDeps(point.x).concat(valueDeps(point.y)))
    case 'map':
      return ast.entries.flatMap((entry) => valueDeps(entry.value))
    case 'call':
      return callDeps(ast.name, ast.args)
    default:
      return []
  }
}

function callDeps(name: string, args: ExprAst[]): string[] {
  const take = (indexes: number[]): string[] => indexes.flatMap((index) => (args[index] ? valueDeps(args[index]) : []))
  if (name === 'prev' || name === 'worst' || name === 'best') return []
  if (name === 'index') return take([0])
  if (name === 'shift') return take([0, 1])
  if (name === 'group_sum' || name === 'group_avg' || name === 'group_min' || name === 'group_max') return take([0, 2])
  if (name === 'group_count') return take([0])
  if (name === 'rank' || name === 'share_rank') return take([0, 3])
  if (name === 'cum_before') return take([0, 1, 4])
  if (name === 'apportion') return take([0, 1, 3])
  return args.flatMap(valueDeps)
}

function exprProblems(text: string, path: string, declared: Set<string>): SpecCheckError[] {
  const parsed = parseExpr(text)
  if (!parsed.ok) {
    const arity = parsed.error.message.includes('参数个数')
    return [err(
      'C4',
      path,
      `表达式不能解析：${parsed.error.message}`,
      arity ? '按这个函数要求的参数个数改，可选参数也不能多写' : '补上缺失的括号、运算符或操作数，写成一条完整表达式',
    )]
  }
  const errors: SpecCheckError[] = []
  const seen = new Set<string>()
  for (const name of exprNames(parsed.ast)) {
    if (declared.has(name) || seen.has(name)) continue
    seen.add(name)
    errors.push(err(
      'C4',
      path,
      `表达式用了没有声明的名字「${name}」`,
      '在 nodes、inputs 的 measures、params、facts、entity.attributes 或 scales 里声明这个编号，或改掉表达式。period.start、period.end、period.days、date 不用声明',
    ))
  }
  return errors
}

function overProblems(ast: ExprAst, over: string, path: string): SpecCheckError[] {
  const errors: SpecCheckError[] = []
  const seen = new Set<string>()
  walkCalls(ast, (name) => {
    if (seen.has(name)) return
    if ((GROUP_FNS.has(name) || DAY_FNS.has(name)) && over !== 'entity') {
      seen.add(name)
      errors.push(err('C4', path, `函数 ${name} 只能写在 over 为 entity 的节点里`, '把这个节点的 over 改成 entity，或换一个不用分组、不逐日汇总的写法'))
    } else if (name === 'prev' && over === 'all') {
      seen.add(name)
      errors.push(err('C4', path, '函数 prev 不能写在 over 为 all 的节点里', '把 over 改成 entity 或 day，或去掉 prev'))
    }
  })
  return errors
}

function duplicateIds(ids: Array<{ id: string; path: string }>): SpecCheckError[] {
  const first = new Map<string, string>()
  const errors: SpecCheckError[] = []
  for (const item of ids) {
    if (!item.id) continue
    const prev = first.get(item.id)
    if (prev) {
      errors.push(err('C4', item.path, `编号「${item.id}」和 ${prev} 重复了`, '同一个编号只能用一次；换一个没被节点、度量、参数、事实或属性占用的编号'))
    } else first.set(item.id, item.path)
  }
  return errors
}

function checkNodeExprs(spec: AssessmentSpec, declared: Set<string>): SpecCheckError[] {
  const errors: SpecCheckError[] = []
  const nodeIds = new Set((spec.nodes ?? []).map((node) => node.id))
  const deps = new Map<string, string[]>()
  ;(spec.nodes ?? []).forEach((node, index) => {
    const path = `nodes[${index}].expr`
    if (!OVERS.has(node.over)) {
      errors.push(err('C4', `nodes[${index}].over`, `over「${String(node.over)}」不合法`, '改成 entity（每个对象一个值）、day（每个对象每天一个值）或 all（全体一个值）'))
    }
    const parsed = parseExpr(node.expr ?? '')
    if (!parsed.ok) {
      errors.push(...exprProblems(node.expr ?? '', path, declared))
      deps.set(node.id, [])
      return
    }
    errors.push(...exprProblems(node.expr ?? '', path, declared).filter((item) => !item.message.startsWith('表达式不能解析')))
    if (OVERS.has(node.over)) errors.push(...overProblems(parsed.ast, node.over, path))
    deps.set(node.id, [...new Set(valueDeps(parsed.ast).filter((name) => nodeIds.has(name) && name !== undefined))])
  })
  errors.push(...cycles(spec, deps))
  return errors
}

function cycles(spec: AssessmentSpec, deps: Map<string, string[]>): SpecCheckError[] {
  const indexById = new Map<string, number>()
  ;(spec.nodes ?? []).forEach((node, index) => {
    if (!indexById.has(node.id)) indexById.set(node.id, index)
  })
  const errors: SpecCheckError[] = []
  const reported = new Set<string>()
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const stack: string[] = []
  const walk = (id: string): void => {
    if (visited.has(id)) return
    if (visiting.has(id)) {
      const at = stack.indexOf(id)
      const cycle = stack.slice(at).concat(id)
      const closer = stack[stack.length - 1] ?? id
      const key = cycle.slice(0, -1).slice().sort().join('\0')
      if (!reported.has(key)) {
        reported.add(key)
        const index = indexById.get(closer) ?? 0
        errors.push(err('C4', `nodes[${index}].expr`, `节点存在循环依赖：${cycle.join(' → ')}`, '拆掉其中一条引用，或把环上的某一步改成不读当前周期的值（prev 读的是上期，不算环）'))
      }
      return
    }
    visiting.add(id)
    stack.push(id)
    for (const dep of deps.get(id) ?? []) walk(dep)
    stack.pop()
    visiting.delete(id)
    visited.add(id)
  }
  for (const node of spec.nodes ?? []) walk(node.id)
  return errors
}

function checkEntityExprs(spec: AssessmentSpec, declared: Set<string>): SpecCheckError[] {
  const errors: SpecCheckError[] = []
  const include = spec.entity?.include
  if (include) {
    const parsed = parseExpr(include)
    errors.push(...exprProblems(include, 'entity.include', declared))
    if (parsed.ok) {
      const seen = new Set<string>()
      walkCalls(parsed.ast, (name) => {
        if (!GROUP_FNS.has(name) || seen.has(name)) return
        seen.add(name)
        errors.push(err('C4', 'entity.include', `纳入条件不能使用函数 ${name}`, '纳入条件里不要写分组或排名函数'))
      })
    }
  }
  const defaults = new Map<string, { index: number; ast: ExprAst }>()
  ;(spec.entity?.attributes ?? []).forEach((attr, index) => {
    if (!attr.default) return
    const parsed = parseExpr(attr.default)
    errors.push(...exprProblems(attr.default, `entity.attributes[${index}].default`, declared))
    if (parsed.ok) defaults.set(attr.id, { index, ast: parsed.ast })
  })
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const stack: string[] = []
  const walk = (id: string): void => {
    if (visited.has(id) || !defaults.has(id)) return
    if (visiting.has(id)) {
      const at = stack.indexOf(id)
      const cycle = stack.slice(at).concat(id)
      const closer = stack[stack.length - 1] ?? id
      const index = defaults.get(closer)?.index ?? 0
      errors.push(err('C4', `entity.attributes[${index}].default`, `属性默认值存在循环：${cycle.join(' → ')}`, '让其中一个默认值不再读另一个还在算的属性'))
      return
    }
    visiting.add(id)
    stack.push(id)
    const row = defaults.get(id)
    if (row) {
      for (const name of valueDeps(row.ast)) if (defaults.has(name)) walk(name)
    }
    stack.pop()
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of defaults.keys()) walk(id)
  return errors
}

function hasNode(spec: AssessmentSpec, id: string | undefined): boolean {
  return !!id && (spec.nodes ?? []).some((node) => node.id === id)
}

function hasAny(spec: AssessmentSpec, id: string | undefined): boolean {
  if (!id) return false
  return hasNode(spec, id)
    || (spec.inputs?.measures ?? []).some((row) => row.id === id)
    || (spec.inputs?.params ?? []).some((row) => row.id === id)
    || (spec.inputs?.facts ?? []).some((row) => row.id === id)
}

function checkRoles(spec: AssessmentSpec): SpecCheckError[] {
  const errors: SpecCheckError[] = []
  const roles = spec.roles
  if (!roles) return [err('C4', 'roles', '缺少 roles', '补上 roles，至少让 total 指向一个存在的节点')]
  if (!hasNode(spec, roles.total)) {
    errors.push(err('C4', 'roles.total', `roles.total「${roles.total ?? ''}」不是已有节点`, '改成 nodes 里存在的编号'))
  }
  if (roles.grade !== undefined && !hasNode(spec, roles.grade)) {
    errors.push(err('C4', 'roles.grade', `roles.grade「${roles.grade}」不是已有节点`, '改成 nodes 里存在的编号，或删掉 grade'))
  }
  if (roles.scale !== undefined && !(spec.scales ?? []).some((scale) => scale.id === roles.scale)) {
    errors.push(err('C4', 'roles.scale', `roles.scale「${roles.scale}」在 scales 里不存在`, '改成某个 scales[].id，或删掉 scale'))
  }
  if (roles.groupBy !== undefined && !(spec.entity?.attributes ?? []).some((attr) => attr.id === roles.groupBy)) {
    errors.push(err('C4', 'roles.groupBy', `roles.groupBy「${roles.groupBy}」不是已有属性`, '改成 entity.attributes 里的编号，或删掉 groupBy'))
  }
  if (roles.basis !== undefined && !hasAny(spec, roles.basis)) {
    errors.push(err('C4', 'roles.basis', `roles.basis「${roles.basis}」不是已有节点或度量`, '改成 nodes 或 inputs.measures 里的编号，或删掉 basis'))
  }
  ;(roles.money ?? []).forEach((row, index) => {
    if (!hasNode(spec, row.node)) {
      errors.push(err('C4', `roles.money[${index}].node`, `roles.money[${index}].node「${row.node}」不是已有节点`, '改成 nodes 里存在的编号'))
    }
  })
  ;(roles.items ?? []).forEach((row, index) => {
    if (!hasNode(spec, row.score)) {
      errors.push(err('C4', `roles.items[${index}].score`, `roles.items[${index}].score「${row.score}」不是已有节点`, '改成 nodes 里存在的编号'))
    }
    if (row.weight !== undefined && !hasNode(spec, row.weight)) {
      errors.push(err('C4', `roles.items[${index}].weight`, `roles.items[${index}].weight「${row.weight}」不是已有节点`, '改成 nodes 里存在的编号，或删掉 weight'))
    }
    if (row.metric !== undefined && !hasAny(spec, row.metric)) {
      errors.push(err('C4', `roles.items[${index}].metric`, `roles.items[${index}].metric「${row.metric}」不是已有节点、度量、参数或事实`, '改成已经声明的编号，或删掉 metric'))
    }
  })
  ;(roles.lines ?? []).forEach((row, index) => {
    if (!hasNode(spec, row.node)) {
      errors.push(err('C4', `roles.lines[${index}].node`, `roles.lines[${index}].node「${row.node}」不是已有节点`, '改成 nodes 里存在的编号'))
    }
  })
  return errors
}

function checkC4(spec: AssessmentSpec, sections: Set<string> | null): SpecCheckError[] {
  const errors: SpecCheckError[] = []
  const declared = declaredNames(spec)
  if (wants(sections, 'nodes')) {
    if (sections !== null) {
      errors.push(...duplicateIds((spec.nodes ?? []).map((node, index) => ({ id: node.id, path: `nodes[${index}].id` }))))
    }
    errors.push(...checkNodeExprs(spec, declared))
  }
  if (wants(sections, 'entity')) {
    if (sections !== null) {
      errors.push(...duplicateIds((spec.entity?.attributes ?? []).map((attr, index) => ({ id: attr.id, path: `entity.attributes[${index}].id` }))))
    }
    errors.push(...checkEntityExprs(spec, declared))
  }
  if (sections === null) {
    const bags: Array<{ id: string; path: string }> = []
    ;(spec.nodes ?? []).forEach((node, index) => bags.push({ id: node.id, path: `nodes[${index}].id` }))
    ;(spec.inputs?.measures ?? []).forEach((row, index) => bags.push({ id: row.id, path: `inputs.measures[${index}].id` }))
    ;(spec.inputs?.params ?? []).forEach((row, index) => bags.push({ id: row.id, path: `inputs.params[${index}].id` }))
    ;(spec.inputs?.facts ?? []).forEach((row, index) => bags.push({ id: row.id, path: `inputs.facts[${index}].id` }))
    ;(spec.entity?.attributes ?? []).forEach((attr, index) => bags.push({ id: attr.id, path: `entity.attributes[${index}].id` }))
    ;(spec.scales ?? []).forEach((scale, index) => bags.push({ id: scale.id, path: `scales[${index}].id` }))
    errors.push(...duplicateIds(bags))
  }
  if (wants(sections, 'roles')) errors.push(...checkRoles(spec))
  return errors
}

function failTexts(spec: AssessmentSpec): Set<string> {
  const texts = new Set<string>()
  const take = (ast: ExprAst): void => {
    walkCalls(ast, (name, args) => {
      if (name === 'fail' && args[0]?.type === 'str') texts.add(args[0].value)
    })
  }
  for (const node of spec.nodes ?? []) {
    const parsed = parseExpr(node.expr ?? '')
    if (parsed.ok) take(parsed.ast)
  }
  for (const attr of spec.entity?.attributes ?? []) {
    if (!attr.default) continue
    const parsed = parseExpr(attr.default)
    if (parsed.ok) take(parsed.ast)
  }
  return texts
}

function acceptableMissing(missing: SpecMissing | null, value: unknown, fails: Set<string>): boolean {
  if (value !== null && value !== undefined) return true
  if (!missing) return false
  if (missing.kind === 'missing-measure' || missing.kind === 'missing-param' || missing.kind === 'missing-fact' || missing.kind === 'pending-param' || missing.kind === 'divide-by-zero') {
    return true
  }
  return missing.kind === 'error' && fails.has(missing.detail)
}

function checkC5(spec: AssessmentSpec, input: SpecRunInput, fails: Set<string>): { errors: SpecCheckError[]; run: SpecRunResult | null } {
  const errors: SpecCheckError[] = []
  ;(runTestCases(spec) ?? []).forEach((row, index) => {
    if (row.ok) return
    errors.push(err(
      'C5',
      `testCases[${index}].expected`,
      `用例「${row.id}」没过：${row.message || '结果和期望不一致'}`,
      '改期望值、容差或这条用例的 inputs，使它和节点表达式的结果一致；表达式本身错了要改表达式',
    ))
  })
  let run: SpecRunResult | null = null
  try {
    run = runSpec(spec, input)
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught)
    errors.push(err('C5', 'roles.total', `合成输入上执行失败：${message}`, '先改掉不能解析的表达式、没有声明的名字和循环依赖，再看合成结果'))
    return { errors, run: null }
  }
  const excluded = new Set((run.excluded ?? []).map((row) => row.id))
  const traces = new Map<string, { value: unknown; missing: SpecMissing | null }>()
  for (const trace of run.traces ?? []) {
    if (trace.date !== null) continue
    traces.set(`${trace.entity}\0${trace.node}`, { value: trace.value, missing: trace.missing })
  }
  const roles = spec.roles
  const wanted: Array<{ path: string; nodeId: string | undefined; label: string }> = [
    { path: 'roles.total', nodeId: roles?.total, label: 'total' },
  ]
  if (roles?.grade) wanted.push({ path: 'roles.grade', nodeId: roles.grade, label: 'grade' })
  for (const role of wanted) {
    if (!role.nodeId || !hasNode(spec, role.nodeId)) {
      errors.push(err('C5', role.path, `角色 ${role.label} 指向的节点不存在，合成输入上没有值`, '先让它指向一个存在的节点'))
      continue
    }
    for (const object of input.objects) {
      if (excluded.has(object.id)) continue
      const got = traces.get(`${object.id}\0${role.nodeId}`)
      const value = got ? got.value : run.values?.[object.id]?.[role.nodeId]
      const missing = got ? got.missing : null
      if (acceptableMissing(missing, value, fails)) continue
      const why = missing ? `${missing.kind}：${missing.detail}` : '没有值，也没有算不出的原因'
      errors.push(err(
        'C5',
        role.path,
        `对象 ${object.id} 的角色 ${role.label}（节点「${role.nodeId}」）算不出：${why}`,
        '缺度量、缺参数、缺事实、参数待通知、分母为 0，或表达式里的 fail("原因")，都算写明了原因；语法错误和未声明的名字要先改掉',
      ))
    }
  }
  return { errors, run }
}

function numericNodeValues(run: SpecRunResult, nodeId: string, excluded: Set<string>): number[] {
  const out: number[] = []
  for (const [objectId, bag] of Object.entries(run.values ?? {})) {
    if (excluded.has(objectId)) continue
    for (const [key, value] of Object.entries(bag ?? {})) {
      if (key !== nodeId && !key.startsWith(`${nodeId}@`)) continue
      if (typeof value === 'number' && Number.isFinite(value)) out.push(value)
    }
  }
  const all = run.all?.[nodeId]
  if (typeof all === 'number' && Number.isFinite(all)) out.push(all)
  return out
}

function weightBacked(tree: SchemeTree, sources: string[] | undefined, weight: number): boolean {
  const wanted = roundNum(weight)
  for (const address of sources ?? []) {
    const text = resolve(tree, address)
    if (text !== undefined && pureNumber(text) === wanted) return true
  }
  return false
}

function matchingScore(spec: AssessmentSpec, name: string | undefined, label: string | undefined): string | null {
  const names = [name, label].filter((item): item is string => !!item)
  for (const row of spec.roles?.items ?? []) {
    if (names.includes(row.label)) return row.score
  }
  // Only a node named as the item's score; a node named as the item itself is usually its metric.
  const scored = names.map(n => `${n}得分`)
  for (const node of spec.nodes ?? []) {
    if (scored.includes(node.id) || scored.includes(node.name)) return node.id
  }
  return null
}

function checkC6(spec: AssessmentSpec, tree: SchemeTree, run: SpecRunResult | null): SpecCheckError[] {
  const errors: SpecCheckError[] = []
  const items = spec.outline?.items ?? []
  const weighted = items
    .map((item, index) => ({ item, index }))
    .filter((row): row is { item: typeof items[number] & { weight: number }; index: number } => typeof row.item.weight === 'number')
  let consistent = true
  for (const row of weighted) {
    if (weightBacked(tree, row.item.source, row.item.weight)) continue
    consistent = false
    errors.push(err(
      'C6',
      `outline.items[${row.index}].weight`,
      `大纲这项的权重 ${showNum(row.item.weight)} 不是它引用的原文里单独写下的数字`,
      '让 weight 等于某个被 source 指到的单元的整段数字（百分数按除以 100 后比较），或改 source 指到那个单元',
    ))
  }
  const excluded = new Set((run?.excluded ?? []).map((row) => row.id))
  if (consistent && weighted.length > 0 && run) {
    const sum = weighted.reduce((total, row) => total + row.item.weight, 0)
    const weightRows = (spec.roles?.items ?? []).map((row, index) => ({ row, index })).filter(({ row }) => row.weight)
    if (weightRows.length === 0) {
      errors.push(err('C6', 'roles.items', `大纲权重合计是 ${showNum(sum)}，但 roles.items 里没有 weight 节点`, '给对应的 roles.items 填上 weight，指向算出该项权重的节点'))
    } else {
      let objects = 0
      let matching = 0
      let example: number | null = null
      for (const [objectId, bag] of Object.entries(run.values ?? {})) {
        if (excluded.has(objectId)) continue
        const values = weightRows.map(({ row }) => bag?.[row.weight as string])
        if (!values.every((value) => typeof value === 'number' && Number.isFinite(value))) continue
        objects++
        const total = (values as number[]).reduce((a, b) => a + b, 0)
        if (Math.abs(total - sum) <= 1e-6) matching++
        else example ??= total
      }
      if (objects === 0) {
        errors.push(err('C6', 'roles.items', '权重节点在合成输入上没有一个对象全部算出数值，没法核对合计', '让 roles.items 的 weight 节点在合成输入上算出数字'))
      } else if (matching < objects) {
        errors.push(err(
          'C6',
          'roles.items',
          `合成输入上 ${objects} 个对象里有 ${objects - matching} 个的权重节点之和不等于大纲 weight 之和 ${showNum(sum)}（例如有对象合计 ${showNum(example ?? 0)}）`,
          '检查权重节点：每个对象上各项权重加起来都应等于原文写的合计；例外规则（迁移、免考等）改权重时也要按原文把合计保持住，原文没写清怎么分就开疑点',
        ))
      }
    }
  }
  if (!run) return errors
  items.forEach((item, index) => {
    if (!item.scoreRange) return
    const range = item.scoreRange
    if (!Array.isArray(range) || range.length !== 2 || !range.every((value) => typeof value === 'number' && Number.isFinite(value)) || range[0] > range[1]) {
      errors.push(err('C6', `outline.items[${index}].scoreRange`, '分值区间要是从低到高的两个有限数字', '写成 [下限, 上限]，下限不大于上限'))
      return
    }
    const nodeId = matchingScore(spec, item.name, item.label)
    if (!nodeId) {
      errors.push(err(
        'C6',
        `outline.items[${index}].scoreRange`,
        `大纲这项写了分值区间，但没有找到对应的得分节点`,
        '把这一项加进 roles.items：label 写大纲的 name，score 指向它的得分节点（调分项、调级项也要登记，失分分析和计算过程目录靠它）',
      ))
      return
    }
    const values = numericNodeValues(run, nodeId, excluded)
    if (values.length === 0) return
    const lo = Math.min(...values)
    const hi = Math.max(...values)
    if (lo < range[0] - 1e-6 || hi > range[1] + 1e-6) {
      errors.push(err(
        'C6',
        `outline.items[${index}].scoreRange`,
        `得分节点「${nodeId}」在合成输入上的取值是 ${showNum(lo)} 到 ${showNum(hi)}，和分值区间 [${showNum(range[0])}, ${showNum(range[1])}] 冲突`,
        '放宽 scoreRange，或改得分节点，使合成输入上的最小值和最大值都落在区间里',
      ))
    }
  })
  return errors
}

function cap(errors: SpecCheckError[]): SpecCheckError[] {
  const groups = new Map<CheckId, SpecCheckError[]>()
  for (const item of errors) {
    const list = groups.get(item.check) ?? []
    list.push(item)
    groups.set(item.check, list)
  }
  const out: SpecCheckError[] = []
  for (const check of ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'] as const) {
    const list = groups.get(check) ?? []
    if (list.length <= CAP) {
      out.push(...list)
      continue
    }
    out.push(...list.slice(0, CAP))
    out.push(err(
      check,
      list[CAP].path,
      `同类错误还有 ${list.length - CAP} 条未列出，共 ${list.length} 条`,
      '先改上面列出的，改完再核对，剩下的会继续出现',
    ))
  }
  return out
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randInt(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1))
}

function randIssued(rng: () => number): number {
  return roundNum(0.5 + randInt(rng, 0, 1000) / 1000)
}

function splitSum(total: number, parts: number, rng: () => number): number[] {
  if (parts <= 1) return [total]
  const out = new Array<number>(parts).fill(0)
  let left = total
  for (let i = 0; i < parts - 1; i++) {
    const take = Math.floor(rng() * (left + 1))
    out[i] = take
    left -= take
  }
  out[parts - 1] = left
  return out
}

function dateUtc(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = Date.UTC(year, month - 1, day)
  const date = new Date(utc)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return utc
}

function iso(utc: number): string {
  const date = new Date(utc)
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${date.getUTCFullYear()}-${month}-${day}`
}

function periodDates(spec: AssessmentSpec): string[] {
  const from = dateUtc(spec.scheme?.range?.from ?? '')
  const to = dateUtc(spec.scheme?.range?.to ?? '')
  if (from === null || to === null || to < from) {
    const start = dateUtc('2000-01-01')!
    return Array.from({ length: 30 }, (_, index) => iso(start + index * 86400000))
  }
  const days = Math.round((to - from) / 86400000) + 1
  return Array.from({ length: days }, (_, index) => iso(from + index * 86400000))
}

function attributeValue(raw: string, type: string | undefined): string | number {
  if (type === 'number' && /^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw)
  return raw
}

/**
 * Thirty objects from `spec.inputs` and `spec.entity` only. `scheme.range` supplies the dates of day grains;
 * nothing is read from disk. The same seed returns the same input. The default seed is 1.
 */
export function syntheticInput(spec: AssessmentSpec, seed = 1): SpecRunInput {
  const rng = mulberry32(seed)
  const dates = periodDates(spec)
  const measures = spec.inputs?.measures ?? []
  const params = spec.inputs?.params ?? []
  const facts = spec.inputs?.facts ?? []
  const globalParams: Record<string, number> = {}
  for (const param of params) {
    if (param.origin !== 'issued' || param.per === 'entity') continue
    globalParams[param.id] = randIssued(rng)
  }
  const globalFacts: Record<string, unknown> = {}
  for (const fact of facts) {
    if (fact.grain !== 'all') continue
    globalFacts[fact.id] = factLiteral(fact, rng, dates[0])
  }
  const objects: SpecRunInput['objects'] = []
  for (let index = 0; index < OBJECT_COUNT; index++) {
    const id = `o${String(index + 1).padStart(2, '0')}`
    const attributes: Record<string, string | number | null> = {}
    for (const attr of spec.entity?.attributes ?? []) {
      const values = attr.values ?? []
      if (values.length === 0) {
        // No listed values (e.g. a grouping sent separately): placeholder groups, unless a default computes it.
        if (attr.default) continue
        if (attr.type === 'number') attributes[attr.id] = index % 3 + 1
        else if (attr.type !== 'date') attributes[attr.id] = `${attr.id}${index % 3 + 1}`
        continue
      }
      attributes[attr.id] = attributeValue(values[index % values.length], attr.type)
    }
    const monthMeasures: Record<string, number | null> = {}
    const dayMeasures: Array<Record<string, number | null>> = dates.map(() => ({}))
    for (const measure of measures) {
      if (measure.grain === 'day') {
        const total = randInt(rng, 1, 1000)
        const parts = splitSum(total, dates.length, rng)
        parts.forEach((part, day) => { dayMeasures[day][measure.id] = part })
        monthMeasures[measure.id] = total
      } else {
        monthMeasures[measure.id] = randInt(rng, 1, 1000)
      }
    }
    const previous: Record<string, number | null> = {}
    for (const measure of measures) {
      if (!measure.previous) continue
      previous[measure.id] = randInt(rng, 1, 1000)
    }
    const objectParams: Record<string, number | string | null> = {}
    for (const param of params) {
      if (param.origin !== 'issued' || param.per !== 'entity') continue
      objectParams[param.id] = randIssued(rng)
    }
    const objectFacts: Record<string, unknown> = {}
    for (const fact of facts) {
      if (fact.grain === 'day' || fact.grain === 'all') continue
      objectFacts[fact.id] = factLiteral(fact, rng, dates[0])
    }
    const days = dates.map((date, day) => {
      const dayFacts: Record<string, unknown> = {}
      for (const fact of facts) {
        if (fact.grain !== 'day') continue
        dayFacts[fact.id] = factLiteral(fact, rng, date)
      }
      return {
        date,
        measures: dayMeasures[day],
        ...(Object.keys(dayFacts).length ? { facts: dayFacts } : {}),
      }
    })
    objects.push({
      id,
      name: id,
      attributes,
      measures: monthMeasures,
      ...(Object.keys(objectParams).length ? { params: objectParams } : {}),
      ...(Object.keys(objectFacts).length ? { facts: objectFacts } : {}),
      ...(dates.length ? { days } : {}),
      ...(Object.keys(previous).length ? { previous: { measures: previous } } : {}),
    })
  }
  return {
    versionId: spec.scheme?.versionId ?? '',
    objects,
    ...(Object.keys(globalParams).length ? { params: globalParams } : {}),
    ...(Object.keys(globalFacts).length ? { facts: globalFacts } : {}),
  }
}

function factLiteral(
  fact: { type?: string; values?: string[] },
  rng: () => number,
  date: string | undefined,
): unknown {
  if (fact.type === 'boolean') return false
  if (fact.type === 'text') return fact.values?.[0] ?? ''
  if (fact.type === 'date') return date ?? '2000-01-01'
  if (fact.type === 'number') return randInt(rng, 1, 1000)
  return fact.values?.[0] ?? null
}

/**
 * Run C1–C6. When `opts.sections` is set, only the checks that read those sections run:
 * C1 for every named section, C2 for nodes and inputs, C4 for nodes, roles and entity.
 * C3, C5 and C6 run only on a full check. At most 50 findings of one check are returned,
 * plus one summary line.
 */
/** Threshold lines shown on pages must be the ones the grade is computed from (C6). */
function checkLinesFeedGrade(spec: AssessmentSpec): SpecCheckError[] {
  const grade = spec.roles?.grade
  const lines = spec.roles?.lines ?? []
  if (!grade || lines.length === 0) return []
  const byId = new Map((spec.nodes ?? []).map(node => [node.id, node]))
  const reached = new Set<string>()
  const stack = [grade]
  while (stack.length) {
    const id = stack.pop()!
    if (reached.has(id)) continue
    reached.add(id)
    const node = byId.get(id)
    if (!node || typeof node.expr !== 'string') continue
    const parsed = parseExpr(node.expr)
    if (parsed.ok) for (const name of exprNames(parsed.ast)) if (!reached.has(name)) stack.push(name)
  }
  const errors: SpecCheckError[] = []
  lines.forEach((line, index) => {
    if (!line?.node || reached.has(line.node)) return
    errors.push(err('C6', `roles.lines[${index}].node`, `阈值线「${line.node}」没有被等级「${grade}」的计算用到`, '页面显示的线要和评级实际比较的线是同一个节点：把评级里比较的名字换成这个节点，或把 roles.lines 改成评级实际用的节点'))
  })
  return errors
}

/** An input no calculation reads is a rule of the scheme that was declared but never applied (C3). */
function checkUnusedInputs(spec: AssessmentSpec): SpecCheckError[] {
  const used = new Set<string>()
  const read = (text: unknown): void => {
    if (typeof text !== 'string') return
    const parsed = parseExpr(text)
    if (parsed.ok) for (const name of exprNames(parsed.ast)) used.add(name)
  }
  for (const node of spec.nodes ?? []) read(node.expr)
  for (const attr of spec.entity?.attributes ?? []) read(attr.default)
  read(spec.entity?.include)
  const errors: SpecCheckError[] = []
  for (const kind of ['measures', 'params', 'facts'] as const) {
    ;((spec.inputs?.[kind] ?? []) as Array<{ id?: string }>).forEach((row, index) => {
      if (!row?.id || used.has(row.id)) return
      errors.push(err('C3', `inputs.${kind}[${index}]`, `声明了「${row.id}」，但没有任何节点用到它`, '它引用的原文规则没有落到计算里：在对应节点的表达式里用上它；确实用不上就删掉，原文规则实现不了的开疑点'))
    })
  }
  return errors
}

/** The outline must list the assessed items, each with its method and source (C3: nothing of the scheme is left out silently). */
function checkOutline(spec: AssessmentSpec): SpecCheckError[] {
  const items = spec.outline?.items ?? []
  if (!items.length) return [err('C3', 'outline.items', '大纲里没有考核项', '把原文的每个考核项写成一条：name、method（一句话写清怎么计分）、source（原文地址），有权重的写 weight')]
  const errors: SpecCheckError[] = []
  items.forEach((item, index) => {
    if (!item?.name || !item?.method) errors.push(err('C3', `outline.items[${index}]`, '大纲这一项缺 name 或 method', '写上原文的项目名和一句话的计分方式'))
    if (!Array.isArray(item?.source) || item.source.length === 0) errors.push(err('C3', `outline.items[${index}].source`, '大纲这一项没有原文地址', '写上这项在原文里的地址（read 返回的 address）'))
  })
  if (!spec.outline?.total?.method) errors.push(err('C3', 'outline.total', '大纲没有写总分怎么合', '写 total: { method, source }'))
  return errors
}

export function checkSpec(spec: AssessmentSpec, tree: SchemeTree, opts?: { sections?: string[] }): SpecCheckError[] {
  const sections = selected(opts)
  const errors: SpecCheckError[] = []
  errors.push(...shapeCheck(spec as unknown as Record<string, unknown>, sections))
  errors.push(...checkC1(spec, tree, sections))
  if (sections === null || sections.has('nodes') || sections.has('inputs')) errors.push(...checkC2(spec, tree, sections))
  if (sections === null) errors.push(...checkC3(spec, tree), ...checkUnusedInputs(spec), ...checkLinesFeedGrade(spec))
  if (sections === null || sections.has('outline')) errors.push(...checkOutline(spec))
  if (sections === null || sections.has('nodes') || sections.has('roles') || sections.has('entity')) {
    errors.push(...checkC4(spec, sections))
  }
  if (sections === null) {
    const input = syntheticInput(spec, 1)
    const fails = failTexts(spec)
    const ran = checkC5(spec, input, fails)
    errors.push(...ran.errors)
    errors.push(...checkC6(spec, tree, ran.run))
  }
  return cap(errors)
}
