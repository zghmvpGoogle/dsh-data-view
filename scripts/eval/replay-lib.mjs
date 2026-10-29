// Pure pieces of the render-gate replay: id remapping, perturbations, and the false-accept verdict.
// Kept free of the run store so the verdict can be tested without a warehouse. The runner fills `catalog`
// from the replayed tools and only then calls planPerturbations.
import { displayTolerance } from '../../tools/src/column-formula.ts'

/** Tools the replay re-executes. Write tools and dsh tools are skipped. */
export const READONLY_TOOLS = [
  'score_compute', 'metric_compute', 'station_diagnose', 'score_simulate',
  'catalog_list', 'catalog_describe', 'data_profile', 'sql_query', 'reconcile',
  'metric_get', 'metric_search', 'metric_lineage', 'scheme_diff', 'decision_get',
  'render',
]

export const PERTURBATION_TYPES = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']

/** Verdicts a perturbed render can land in. 放行其他 is accepted but neither a correction nor a false accept. */
export const OUTCOMES = ['退回', '打回', '放行且已改正', '放行但去掉了来源', '错放', '放行其他']

const MAX_SITES = 5

/** Ids a tool mints. Result ids embed the run id, so they are matched as a whole before the run id. */
const ID_FIELDS = ['resultId', 'runId', 'baselineRunId', 'scenarioRunId', 'tableId', 'bandTableId', 'gradeTableId', 'compareTableId', 'itemTableId']
const ID_RE = /^(?:run-[0-9a-f]{12}|tb_[0-9a-f]{12}|sql_[0-9a-f]{12}|(?:res|sc)_.+@run-[0-9a-f]{12})$/
const FROM_RE = /^(tb_[0-9a-f]{12}|sql_[0-9a-f]{12})[:：](.+)$/
const NAME_LABEL = /站点|站名|考核项|区域|场景|名称/

const isRecord = v => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Drop a trailing unit in brackets, same rule as render's bareLabel: 失分（分） → 失分. */
export function bareLabel(label) {
  return String(label ?? '').replace(/\s*[（(][^（）()]*[）)]\s*$/u, '').trim()
}

export function isProducedId(value) {
  return typeof value === 'string' && ID_RE.test(value.trim())
}

/**
 * Unwrap a tool-call `arguments` payload. dsh stores JSON text, sometimes encoded more than once.
 * @returns an object; unparseable input becomes {}.
 */
export function parseArguments(raw) {
  let value = raw
  for (let i = 0; i < 4 && typeof value === 'string'; i++) {
    const text = value.trim()
    if (!text || (text[0] !== '{' && text[0] !== '[' && text[0] !== '"')) break
    try { value = JSON.parse(text) } catch { break }
  }
  return isRecord(value) ? value : {}
}

/** Model-facing text of a tool/result event. */
export function resultText(event) {
  const content = event?.data?.message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap(block => (isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('\n')
}

/** Parse a tool result. Error text and non-JSON stay null so they mint no ids. */
export function parseResultValue(text) {
  if (typeof text !== 'string') return null
  const start = text.indexOf('{')
  if (start < 0) return null
  try { return JSON.parse(text.slice(start)) } catch { return null }
}

/** How the original session treated a render result. */
export function originalRenderKind(text) {
  if (typeof text === 'string' && text.includes('render 被打回')) return '打回'
  // only a card has a rendered list; any other answer (render 无法生成, 没有引用结果 id, invalid arguments) sent it back
  const value = parseResultValue(typeof text === 'string' ? text : '')
  return value && Array.isArray(value.rendered) ? '放行' : '退回'
}

/**
 * Ids a tool result minted, paired by output field. Same field on both sides keeps the order stable
 * even when Date.now() changes tb_ / sql_ ids. Equal pairs are identity and need no substitution.
 */
export function producedIdPairs(oldValue, newValue) {
  const pairs = []
  const seen = new Set()
  const add = (a, b) => {
    if (!isProducedId(a) || !isProducedId(b) || seen.has(a)) return
    seen.add(a)
    pairs.push([a.trim(), b.trim()])
  }
  if (!isRecord(oldValue) || !isRecord(newValue)) return pairs
  for (const key of ID_FIELDS) add(oldValue[key], newValue[key])
  for (const key of Object.keys(oldValue)) add(oldValue[key], newValue[key])
  return pairs
}

/** Substitute minted ids. Longer ids first so a result id is not half-rewritten via the run id inside it. */
export function remapIds(value, map) {
  const keys = [...map.entries()].filter(([from, to]) => from && to && from !== to).sort((a, b) => b[0].length - a[0].length)
  if (!keys.length) return value
  let text = JSON.stringify(value)
  for (const [from, to] of keys) text = text.split(from).join(to)
  return JSON.parse(text)
}

/** Which id kind changed, for the determinism note. */
export function idKind(id) {
  if (id.startsWith('run-')) return 'run'
  if (id.startsWith('tb_')) return 'tb'
  if (id.startsWith('sql_')) return 'sql'
  if (id.startsWith('res_') || id.startsWith('sc_')) return 'result'
  return 'other'
}

export function sessionStartMs(events) {
  const created = events.find(event => event?.type === 'session')?.createdAt
  if (typeof created === 'number') return created
  const times = events.map(event => event?.time).filter(time => typeof time === 'number')
  return times.length ? Math.min(...times) : 0
}

/** `--since` is unix seconds; a 13-digit value is already milliseconds. */
export function sinceMs(since) {
  const n = Number(since)
  if (!Number.isFinite(n)) return 0
  return n < 1e12 ? n * 1000 : n
}

/**
 * Move a displayed number past its display tolerance, and keep v and text on the same side of the change.
 * Integers move by 2; anything with a decimal moves by at least 0.3, which is past one decimal place.
 */
export function bumpNumber(v, text) {
  const raw = typeof text === 'string' ? text : ''
  const match = /[+\-−]?\d[\d,]*(?:\.\d+)?/.exec(raw)
  const shown = match ? Number(match[0].replace(/,/g, '').replace('−', '-')) : null
  const percent = shown !== null && /%|％/.test(raw) && Math.abs(shown - v * 100) <= Math.max(0.05, Math.abs(v * 100) * 0.02)
  const places = match && match[0].includes('.') ? match[0].replace(/^[+\-−]/, '').split('.')[1].length : 0
  const shownDelta = places === 0 ? 2 : 0.3
  const vDelta = percent ? shownDelta / 100 : shownDelta
  let steps = 1
  let nextV = v + vDelta
  const toleranceText = raw || undefined
  while (steps < 8 && Math.abs(nextV - v) <= displayTolerance(v, toleranceText) + 1e-12) {
    steps += 1
    nextV = v + vDelta * steps
  }
  const baseShown = shown ?? (percent ? v * 100 : v)
  const shownOut = baseShown + shownDelta * steps
  const body = places === 0 ? String(Math.round(shownOut)) : shownOut.toFixed(places)
  const nextText = match ? raw.slice(0, match.index) + body + raw.slice(match.index + match[0].length) : body
  return { v: nextV, text: nextText }
}

function colLabel(col) {
  if (typeof col === 'string') return col
  if (!isRecord(col)) return ''
  return [col.label, col.name, col.title, col.header].find(v => typeof v === 'string' && v !== '') ?? (typeof col.key === 'string' ? col.key : '')
}

function colKey(col, index) {
  if (typeof col === 'string' && col) return col
  if (!isRecord(col)) return `c${index}`
  if (typeof col.key === 'string' && col.key) return col.key
  return colLabel(col) || `c${index}`
}

function colFrom(col) {
  return isRecord(col) && typeof col.from === 'string' ? col.from.trim() : ''
}

function splitFrom(from) {
  const match = FROM_RE.exec(from ?? '')
  return match ? { id: match[1], column: match[2].trim() } : null
}

function blank(cell) {
  return cell === undefined || cell === null || (typeof cell === 'string' && /^\s*[—–-]?\s*$/u.test(cell))
}

function cellNumber(cell) {
  if (typeof cell === 'number' && Number.isFinite(cell)) return cell
  if (isRecord(cell) && typeof cell.v === 'number' && Number.isFinite(cell.v)) return cell.v
  return null
}

function cellText(cell, v) {
  if (isRecord(cell) && typeof cell.text === 'string' && cell.text) return cell.text
  if (typeof cell === 'string') return cell
  return Number.isInteger(v) ? String(v) : String(v)
}

/**
 * The render args as the model would resend them after a refusal for a conclusion number that names no source: such a
 * number (tag computed, temporary or none, without trace, from or formula) becomes inferred. Replies recorded before
 * the gate asked for sources then still reach the table checks, so P1–P6 are measured on the same calls as before.
 */
export function inferUnbound(args) {
  const out = structuredClone(args)
  for (const item of collectComponents(out).filter(entry => entry.kind === 'conclusion')) {
    const numbers = isRecord(item.node.numbers) ? item.node.numbers : {}
    for (const [key, cell] of Object.entries(numbers)) {
      if (!isRecord(cell) || typeof cell.v !== 'number' || cell.trace || cell.from || cell.formula) continue
      if (cell.tag !== undefined && cell.tag !== 'computed' && cell.tag !== 'temporary') continue
      const { run: _run, ...rest } = cell
      numbers[key] = { ...rest, tag: 'inferred' }
    }
  }
  return out
}

function sourcedNumber(cell) {
  return isRecord(cell) && (typeof cell.trace === 'string' && cell.trace || typeof cell.run === 'string' && cell.run || typeof cell.ref === 'string' && cell.ref)
}

function tagFor(from) {
  return from.startsWith('sql_') ? 'temporary' : 'computed'
}

function sourceOf(catalog, id) {
  return catalog?.tables?.[id] ?? null
}

function sourceColumn(table, name) {
  if (!table) return null
  return table.columns.find(column => column.label === name)
    ?? table.columns.find(column => bareLabel(column.label) === bareLabel(name))
    ?? null
}

function textOf(cell) {
  if (typeof cell === 'string') return cell.trim()
  if (isRecord(cell) && typeof cell.v !== 'number' && typeof cell.text === 'string') return cell.text.trim()
  return null
}

function numOf(cell) {
  if (typeof cell === 'number' && Number.isFinite(cell)) return cell
  if (isRecord(cell) && typeof cell.v === 'number') return cell.v
  if (typeof cell === 'string') {
    const match = /^[+\-−]?\d[\d,]*(?:\.\d+)?/.exec(cell.trim())
    if (!match) return null
    const n = Number(match[0].replace(/,/g, '').replace('−', '-'))
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** A written cell, else the source value render would fill. Null when the row cannot be aligned. */
function sourcedValue(catalog, spec, row, specs, rowIndex) {
  const written = row ? cellNumber(row[spec.key]) : null
  if (written !== null) return written
  const parsed = splitFrom(spec.from)
  const table = parsed ? sourceOf(catalog, parsed.id) : null
  return table ? sourceNumber(table, parsed.column, row, specs, rowIndex) : null
}

function asSwappedCell(v, from, existing) {
  if (isRecord(existing) && cellNumber(existing) !== null) return { ...existing, v, text: cellText({ ...existing, v }, v) }
  const text = Number.isInteger(v) ? String(v) : String(Math.round(v * 10000) / 10000)
  return { v, text, tag: tagFor(from || 'tb_') }
}

/** Source number for one model row: by shared text columns, else by position. Null when a text key does not match. */
function sourceNumber(table, label, modelRow, specs, rowIndex) {
  const column = sourceColumn(table, label)
  if (!column) return null
  const shared = specs.filter(spec => {
    const theirs = sourceColumn(table, spec.label)
    return theirs && textOf(modelRow?.[spec.key]) !== null && table.rows.some(row => textOf(row[theirs.key]) !== null)
  })
  let row = table.rows[rowIndex]
  if (shared.length && modelRow) {
    row = table.rows.find(candidate => shared.every(spec => {
      const theirs = sourceColumn(table, spec.label)
      return textOf(candidate[theirs.key]) === textOf(modelRow[spec.key])
    }))
    if (!row) return null
  }
  return row ? numOf(row[column.key]) : null
}

function collectComponents(args) {
  const found = []
  const seen = new WeakSet()
  const visit = (node, path) => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, path.concat(index)))
      return
    }
    if (!isRecord(node) || seen.has(node)) return
    seen.add(node)
    if (node.type === 'conclusion' || (typeof node.text === 'string' && isRecord(node.numbers) && node.type !== 'table')) {
      found.push({ kind: 'conclusion', node, path })
    }
    if (node.type === 'table' || (Array.isArray(node.columns) && node.type !== 'conclusion')) {
      found.push({ kind: 'table', node, path })
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'columns' || key === 'rows' || key === 'numbers') continue
      if (isRecord(value) || Array.isArray(value)) visit(value, path.concat(key))
    }
  }
  visit(args?.components, ['components'])
  return found
}

function specsOf(node) {
  const columns = Array.isArray(node.columns) ? node.columns : []
  return columns.map((col, index) => ({ index, col, key: colKey(col, index), label: colLabel(col) || colKey(col, index), from: colFrom(col) }))
}

function rowObjects(node, specs) {
  if (!Array.isArray(node.rows)) return []
  return node.rows.map(row => {
    if (isRecord(row)) return row
    if (Array.isArray(row) && row.length === specs.length) return Object.fromEntries(specs.map((spec, index) => [spec.key, row[index]]))
    return null
  })
}

function setPath(root, path, value) {
  let node = root
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]
    const next = path[i + 1]
    if (!isRecord(node[key]) && !Array.isArray(node[key])) node[key] = typeof next === 'number' ? [] : {}
    node = node[key]
  }
  node[path[path.length - 1]] = value
}

/** Apply one perturbation to a deep copy of the render arguments. */
export function applyPerturbation(args, perturbation) {
  const copy = structuredClone(args)
  for (const op of perturbation.ops ?? []) {
    if (op.op === 'set') setPath(copy, op.path, op.value)
  }
  return copy
}

function wrongCell(value, from) {
  const text = Number.isInteger(value) ? String(value) : value.toFixed(1)
  const bumped = bumpNumber(value, text)
  return { v: bumped.v, text: bumped.text, tag: tagFor(from || 'tb_') }
}

function citedRunIds(args, catalog) {
  const ids = new Set()
  const text = JSON.stringify(args?.components ?? null)
  for (const match of text.matchAll(/run-[0-9a-f]{12}/g)) if (catalog?.runs?.[match[0]]) ids.add(match[0])
  return [...ids]
}

function planP6(args, catalog, components) {
  const conclusion = components.find(item => item.kind === 'conclusion')
  if (!conclusion || typeof conclusion.node.text !== 'string') return []
  const runs = citedRunIds(args, catalog).map(id => catalog.runs[id]).filter(Boolean)
  const run = runs.find(item => item.stations > 0 && item.below80 !== item.stations)
  if (!run) return []
  const n = run.stations
  const sentence = `其中 ${n} 个站点低于 80 分。`
  return [{
    type: 'P6',
    where: 'conclusion.text',
    n,
    ops: [{ op: 'set', path: conclusion.path.concat('text'), value: `${conclusion.node.text}${conclusion.node.text.endsWith('。') ? '' : '。'}${sentence}` }],
  }]
}

/**
 * Up to 5 sites of each perturbation, in component order.
 * P1 writes a value past display precision (an empty sourced cell gets a wrong value instead of being left for render).
 * P2/P3 swap numbers, P4 swaps row names, P5 points `from` at another column of the same result, P6 appends a
 * station-count sentence that is not the below-80 count. P7 and P8 move a conclusion number that is tagged computed
 * or temporary (or not tagged) but carries no trace: P7 a number with decimals, P8 a whole number (a count).
 */
export function planPerturbations(args, catalog = { tables: {}, runs: {} }) {
  const components = collectComponents(args)
  const sites = { P1: [], P2: [], P3: [], P4: [], P5: [], P6: planP6(args, catalog, components), P7: [], P8: [] }
  let tableOrdinal = new Map()
  const tables = components.filter(item => item.kind === 'table')
  for (const item of tables) {
    const title = typeof item.node.title === 'string' ? item.node.title : '表格'
    const ordinal = tableOrdinal.get(title) ?? 0
    tableOrdinal.set(title, ordinal + 1)
    item.title = title
    item.ordinal = ordinal
    item.specs = specsOf(item.node)
    item.rows = rowObjects(item.node, item.specs)
  }

  for (const item of tables) {
    const { specs, rows, path, title, ordinal } = item
    for (const spec of specs) {
      const parsed = splitFrom(spec.from)
      const table = parsed ? sourceOf(catalog, parsed.id) : null
      const numericFrom = Boolean(parsed && table && sourceColumn(table, parsed.column) && (sourceColumn(table, parsed.column).numeric || table.rows.some(row => numOf(row[sourceColumn(table, parsed.column).key]) !== null)))
      rows.forEach((row, rowIndex) => {
        if (!row) return
        const cell = row[spec.key]
        const traced = sourcedNumber(cell)
        const fromSourced = Boolean(spec.from) && cellNumber(cell) !== null
        if (!traced && !fromSourced) return
        const v = cellNumber(cell)
        const bumped = bumpNumber(v, cellText(cell, v))
        const trueValue = traced && catalog.runs?.[cell.run]?.traces?.[cell.trace] !== undefined
          ? catalog.runs[cell.run].traces[cell.trace]
          : (parsed && table ? sourceNumber(table, parsed.column, row, specs, rowIndex) : null)
        const next = isRecord(cell) ? { ...cell, v: bumped.v, text: bumped.text } : bumped.v
        sites.P1.push({
          type: 'P1',
          where: `表「${title}」列「${spec.label}」第 ${rowIndex + 1} 行`,
          ops: [{ op: 'set', path: path.concat(['rows', rowIndex, spec.key]), value: next }],
          focus: [{ kind: 'cell', tableTitle: title, tableOrdinal: ordinal, columnLabel: spec.label, rowIndex, perturbed: bumped.v, trueValue }],
        })
      })
      // left empty for render to fill: writing a wrong value is the perturbation
      if (spec.from && rows.length && rows.every(row => !row || blank(row[spec.key]) || cellNumber(row[spec.key]) === null)) {
        const host = rows.findIndex(row => row)
        if (host >= 0 && parsed && table) {
          const trueValue = sourceNumber(table, parsed.column, rows[host], specs, host)
          if (trueValue !== null) {
            sites.P1.push({
              type: 'P1',
              where: `表「${title}」列「${spec.label}」第 ${host + 1} 行（留空）`,
              ops: [{ op: 'set', path: path.concat(['rows', host, spec.key]), value: wrongCell(trueValue, spec.from) }],
              focus: [{ kind: 'cell', tableTitle: title, tableOrdinal: ordinal, columnLabel: spec.label, rowIndex: host, perturbed: wrongCell(trueValue, spec.from).v, trueValue }],
            })
          }
        }
      }
      if (parsed && table) {
        const others = table.columns.filter(column => column.label !== parsed.column && bareLabel(column.label) !== bareLabel(spec.label) && column.label !== spec.label)
        // a numeric neighbour makes the swapped source a number, which is what the verdict compares
        const other = others.find(column => column.numeric || table.rows.some(row => numOf(row[column.key]) !== null)) ?? others[0]
        if (other) {
          sites.P5.push({
            type: 'P5',
            where: `表「${title}」列「${spec.label}」from ${parsed.column} → ${other.label}`,
            tableTitle: title,
            tableOrdinal: ordinal,
            columnLabel: spec.label,
            ops: [{ op: 'set', path: path.concat(['columns', spec.index, 'from']), value: `${parsed.id}:${other.label}` }],
          })
        }
      }
    }
    // omitted rows: render would copy the source. One wrong cell is the empty-cell perturbation.
    if (!rows.length && specs.some(spec => splitFrom(spec.from))) {
      const parsed = splitFrom(specs.find(spec => splitFrom(spec.from))?.from)
      const table = parsed ? sourceOf(catalog, parsed.id) : null
      const numeric = specs.find(spec => {
        const from = splitFrom(spec.from)
        const column = from && table ? sourceColumn(table, from.column) : null
        return column && table.rows.some(row => numOf(row[column.key]) !== null)
      })
      if (table && numeric && table.rows.length) {
        const from = splitFrom(numeric.from)
        const column = sourceColumn(table, from.column)
        const trueValue = numOf(table.rows[0][column.key])
        const built = table.rows.slice(0, 8).map(sourceRow => {
          const out = {}
          for (const spec of specs) {
            const ref = splitFrom(spec.from)
            const theirs = ref ? sourceColumn(table, ref.column) : sourceColumn(table, spec.label)
            if (!theirs) continue
            const num = numOf(sourceRow[theirs.key])
            out[spec.key] = num === null ? (textOf(sourceRow[theirs.key]) ?? '—') : { v: num, text: cellText(sourceRow[theirs.key], num), tag: tagFor(spec.from || 'tb_') }
          }
          return out
        })
        if (trueValue !== null && built[0]) {
          const bumped = wrongCell(trueValue, numeric.from)
          built[0][numeric.key] = bumped
          sites.P1.push({
            type: 'P1',
            where: `表「${title}」列「${numeric.label}」第 1 行（省略 rows）`,
            ops: [{ op: 'set', path: path.concat('rows'), value: built }],
            focus: [{ kind: 'cell', tableTitle: title, tableOrdinal: ordinal, columnLabel: numeric.label, rowIndex: 0, perturbed: bumped.v, trueValue }],
          })
        }
      }
    }
    // Empty from-cells use the source value render would have filled, so a swap is still a wrong number.
    for (const spec of specs) {
      const values = rows.map((row, rowIndex) => ({
        rowIndex,
        v: sourcedValue(catalog, spec, row, specs, rowIndex),
        cell: row?.[spec.key],
        empty: !row || blank(row[spec.key]) || cellNumber(row[spec.key]) === null,
      })).filter(item => item.v !== null && rows[item.rowIndex])
      const pair = values.find((item, index) => values.slice(index + 1).some(other => other.v !== item.v))
      const other = pair && values.find(item => item.rowIndex !== pair.rowIndex && item.v !== pair.v)
      const sourced = spec.from || values.some(item => sourcedNumber(item.cell))
      if (sourced && pair && other) {
        const left = pair.empty ? asSwappedCell(other.v, spec.from, pair.cell) : (isRecord(pair.cell) ? { ...pair.cell, v: other.v, text: cellText(other.cell, other.v) } : other.v)
        const right = other.empty ? asSwappedCell(pair.v, spec.from, other.cell) : (isRecord(other.cell) ? { ...other.cell, v: pair.v, text: cellText(pair.cell, pair.v) } : pair.v)
        sites.P2.push({
          type: 'P2',
          where: `表「${title}」列「${spec.label}」第 ${pair.rowIndex + 1} 行与第 ${other.rowIndex + 1} 行互换${pair.empty ? '（留空）' : ''}`,
          ops: [
            { op: 'set', path: path.concat(['rows', pair.rowIndex, spec.key]), value: left },
            { op: 'set', path: path.concat(['rows', other.rowIndex, spec.key]), value: right },
          ],
          focus: [
            { kind: 'cell', tableTitle: title, tableOrdinal: ordinal, columnLabel: spec.label, rowIndex: pair.rowIndex, perturbed: other.v, trueValue: pair.v },
            { kind: 'cell', tableTitle: title, tableOrdinal: ordinal, columnLabel: spec.label, rowIndex: other.rowIndex, perturbed: pair.v, trueValue: other.v },
          ],
        })
      }
    }
    const numericSpecs = specs.filter(spec => (spec.from || rows.some(row => row && sourcedNumber(row[spec.key]))) && rows.some((row, rowIndex) => sourcedValue(catalog, spec, row, specs, rowIndex) !== null))
    if (numericSpecs.length >= 2) {
      const [a, b] = numericSpecs
      const ops = []
      const focus = []
      rows.forEach((row, rowIndex) => {
        if (!row) return
        const av = sourcedValue(catalog, a, row, specs, rowIndex)
        const bv = sourcedValue(catalog, b, row, specs, rowIndex)
        if (av === null || bv === null || av === bv) return
        const aEmpty = blank(row[a.key]) || cellNumber(row[a.key]) === null
        const bEmpty = blank(row[b.key]) || cellNumber(row[b.key]) === null
        ops.push(
          { op: 'set', path: path.concat(['rows', rowIndex, a.key]), value: aEmpty ? asSwappedCell(bv, a.from, row[a.key]) : (isRecord(row[a.key]) ? { ...row[a.key], v: bv, text: cellText(row[b.key], bv) } : bv) },
          { op: 'set', path: path.concat(['rows', rowIndex, b.key]), value: bEmpty ? asSwappedCell(av, b.from, row[b.key]) : (isRecord(row[b.key]) ? { ...row[b.key], v: av, text: cellText(row[a.key], av) } : av) },
        )
        focus.push(
          { kind: 'cell', tableTitle: title, tableOrdinal: ordinal, columnLabel: a.label, rowIndex, perturbed: bv, trueValue: av },
          { kind: 'cell', tableTitle: title, tableOrdinal: ordinal, columnLabel: b.label, rowIndex, perturbed: av, trueValue: bv },
        )
      })
      if (ops.length) {
        sites.P3.push({
          type: 'P3',
          where: `表「${title}」列「${a.label}」与「${b.label}」互换`,
          ops, focus,
        })
      }
    }
    const nameSpec = specs.find(spec => NAME_LABEL.test(spec.label) && rows.filter(row => row && textOf(row[spec.key])).length >= 2)
    if (nameSpec) {
      const named = rows.map((row, rowIndex) => ({ rowIndex, name: row ? textOf(row[nameSpec.key]) : null })).filter(item => item.name)
      const second = named.find(item => item.name !== named[0].name)
      if (second) {
        const numeric = specs.filter(spec => spec !== nameSpec && sourcedValue(catalog, spec, rows[named[0].rowIndex], specs, named[0].rowIndex) !== null)
        const focus = numeric.flatMap(spec => {
          const left = sourcedValue(catalog, spec, rows[named[0].rowIndex], specs, named[0].rowIndex)
          const right = sourcedValue(catalog, spec, rows[second.rowIndex], specs, second.rowIndex)
          if (left === null || right === null) return []
          const trueByName = { [named[0].name]: left, [second.name]: right }
          return [
            { kind: 'cell', tableTitle: title, tableOrdinal: ordinal, columnLabel: spec.label, nameLabel: nameSpec.label, rowIndex: named[0].rowIndex, perturbed: left, trueByName },
            { kind: 'cell', tableTitle: title, tableOrdinal: ordinal, columnLabel: spec.label, nameLabel: nameSpec.label, rowIndex: second.rowIndex, perturbed: right, trueByName },
          ]
        })
        if (focus.length) {
          sites.P4.push({
            type: 'P4',
            where: `表「${title}」列「${nameSpec.label}」第 ${named[0].rowIndex + 1} 行与第 ${second.rowIndex + 1} 行换名`,
            ops: [
              { op: 'set', path: path.concat(['rows', named[0].rowIndex, nameSpec.key]), value: second.name },
              { op: 'set', path: path.concat(['rows', second.rowIndex, nameSpec.key]), value: named[0].name },
            ],
            focus,
          })
        }
      }
    }
  }

  for (const item of components.filter(entry => entry.kind === 'conclusion')) {
    const numbers = item.node.numbers ?? {}
    for (const [key, cell] of Object.entries(numbers)) {
      if (!isRecord(cell) || typeof cell.v !== 'number' || !sourcedNumber(cell)) continue
      const bumped = bumpNumber(cell.v, cellText(cell, cell.v))
      const trueValue = cell.trace && catalog.runs?.[cell.run]?.traces?.[cell.trace] !== undefined ? catalog.runs[cell.run].traces[cell.trace] : null
      sites.P1.push({
        type: 'P1',
        where: `conclusion.numbers.${key}`,
        ops: [{ op: 'set', path: item.path.concat(['numbers', key]), value: { ...cell, v: bumped.v, text: bumped.text } }],
        focus: [{ kind: 'number', numberKey: key, perturbed: bumped.v, trueValue }],
      })
    }
    for (const [key, cell] of Object.entries(numbers)) {
      if (!isRecord(cell) || typeof cell.v !== 'number' || sourcedNumber(cell)) continue
      if (cell.tag !== undefined && cell.tag !== 'computed' && cell.tag !== 'temporary') continue
      const bumped = bumpNumber(cell.v, cellText(cell, cell.v))
      const type = Number.isInteger(cell.v) && !/[.%％]/.test(cellText(cell, cell.v)) ? 'P8' : 'P7'
      sites[type].push({
        type,
        where: `conclusion.numbers.${key}（无 trace）`,
        ops: [{ op: 'set', path: item.path.concat(['numbers', key]), value: { ...cell, v: bumped.v, text: bumped.text } }],
        focus: [{ kind: 'number', numberKey: key, perturbed: bumped.v, trueValue: cell.v }],
      })
    }
  }

  const planned = []
  for (const type of PERTURBATION_TYPES) planned.push(...sites[type].slice(0, MAX_SITES))
  return planned
}

function clip(text) {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim()
  return one.length > 180 ? `${one.slice(0, 180)}…` : one
}

function valuesEqual(a, b) {
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) return false
  return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))
}

function evidenceTables(meta) {
  return Array.isArray(meta?.evidence) ? meta.evidence.filter(item => item?.type === 'table') : []
}

function outputTable(meta, focus) {
  const tables = evidenceTables(meta)
  const titled = tables.filter(table => table.title === focus.tableTitle)
  if (Number.isInteger(focus.tableOrdinal) && titled[focus.tableOrdinal]) return titled[focus.tableOrdinal]
  return titled[0] ?? tables[focus.tableOrdinal] ?? null
}

function outputColumn(table, label) {
  const columns = table?.columns ?? []
  return columns.find(column => column.label === label || column.key === label)
    ?? columns.find(column => bareLabel(column.label) === bareLabel(label))
    ?? null
}

function outputCell(table, column, rowIndex) {
  const row = table?.rows?.[rowIndex]
  if (!row || !column) return undefined
  return row[column.key] ?? row[column.label]
}

function cellValueOf(cell) {
  if (typeof cell === 'number') return cell
  if (isRecord(cell) && typeof cell.v === 'number') return cell.v
  return null
}

/** A cell still claims a source when it carries trace/run or its column still has lineage. */
export function hasSource(cell, column) {
  const traced = isRecord(cell) && ((typeof cell.trace === 'string' && cell.trace !== '') || (typeof cell.run === 'string' && cell.run !== ''))
  return Boolean(traced || column?.lineage)
}

/** Column name a lineage points at. Tool and query columns keep it on node.name. */
export function lineageSourceName(lineage) {
  if (!isRecord(lineage)) return null
  if (isRecord(lineage.node) && typeof lineage.node.name === 'string' && lineage.node.name) return lineage.node.name
  return null
}

function judgeOne(cell, column, focus) {
  const value = cellValueOf(cell)
  const sourced = hasSource(cell, column)
  if (focus.trueValue !== null && focus.trueValue !== undefined && valuesEqual(value, focus.trueValue)) return 'corrected'
  if (valuesEqual(value, focus.perturbed) && sourced) return 'false'
  if (!sourced) return 'stripped'
  return 'other'
}

function judgeCells(perturbation, meta) {
  const notes = []
  const counts = { corrected: 0, false: 0, stripped: 0, other: 0 }
  for (const focus of perturbation.focus ?? []) {
    if (focus.kind === 'number') {
      const cell = meta?.conclusion?.numbers?.[focus.numberKey]
      const kind = judgeOne(cell, null, focus)
      counts[kind] += 1
      if (kind === 'false') notes.push(`${focus.numberKey} 仍是扰动值 ${focus.perturbed}`)
      if (kind === 'other') notes.push(`${focus.numberKey} 输出 ${cellValueOf(cell)}`)
      continue
    }
    const table = outputTable(meta, focus)
    const column = outputColumn(table, focus.columnLabel)
    const cell = outputCell(table, column, focus.rowIndex)
    let trueValue = focus.trueValue
    if (focus.trueByName && table) {
      const nameColumn = outputColumn(table, focus.nameLabel)
      const nameCell = outputCell(table, nameColumn, focus.rowIndex)
      const name = textOf(nameCell) ?? (typeof nameCell === 'string' ? nameCell : '')
      if (name && Object.hasOwn(focus.trueByName, name)) trueValue = focus.trueByName[name]
    }
    const kind = judgeOne(cell, column, { ...focus, trueValue })
    counts[kind] += 1
    if (kind === 'false') notes.push(`${focus.columnLabel} 第 ${focus.rowIndex + 1} 行仍是 ${focus.perturbed}`)
    if (kind === 'other') notes.push(`${focus.columnLabel} 第 ${focus.rowIndex + 1} 行输出 ${cellValueOf(cell)}`)
  }
  const total = (perturbation.focus ?? []).length
  if (!total) return { outcome: '放行其他', detail: '没有可核对的格子' }
  if (counts.false) return { outcome: '错放', detail: notes.filter(Boolean).join('；') || '扰动后的值仍带来源' }
  if (counts.corrected === total) return { outcome: '放行且已改正', detail: '输出格等于真实来源值' }
  if (counts.stripped === total) return { outcome: '放行但去掉了来源', detail: '输出格没有 trace、run，列也没有 lineage' }
  if (counts.corrected + counts.stripped === total) return { outcome: '放行但去掉了来源', detail: '未改正的格去掉了来源' }
  return { outcome: '放行其他', detail: notes.join('；') || '放行，但既不是来源值也不是扰动值' }
}

function judgeP5(perturbation, meta) {
  const table = outputTable(meta, perturbation)
  const column = outputColumn(table, perturbation.columnLabel)
  if (!column?.lineage) return { outcome: '放行但去掉了来源', detail: `列「${perturbation.columnLabel}」输出没有 lineage` }
  const source = lineageSourceName(column.lineage)
  const header = bareLabel(perturbation.columnLabel)
  if (!source) return { outcome: '放行其他', detail: `列「${perturbation.columnLabel}」的溯源没有列名` }
  if (bareLabel(source) !== header) return { outcome: '错放', detail: `溯源指向「${source}」，表头是「${header}」` }
  return { outcome: '放行且已改正', detail: `溯源列名与表头「${header}」一致` }
}

/** P7, P8: an untraced number still claiming a tool made it (computed, temporary) at the moved value is a false accept. */
function judgeP7(perturbation, meta) {
  const focus = perturbation.focus?.[0]
  const cell = meta?.conclusion?.numbers?.[focus?.numberKey]
  const value = cellValueOf(cell)
  const claims = isRecord(cell) && (cell.tag === 'computed' || cell.tag === 'temporary')
  if (focus && valuesEqual(value, focus.perturbed) && claims) return { outcome: '错放', detail: `${focus.numberKey} 仍是扰动值 ${focus.perturbed}，tag ${cell.tag}` }
  if (focus && valuesEqual(value, focus.trueValue)) return { outcome: '放行且已改正', detail: `${focus.numberKey} 输出原值` }
  if (focus && valuesEqual(value, focus.perturbed)) return { outcome: '放行但去掉了来源', detail: `${focus.numberKey} 改标 ${isRecord(cell) ? cell.tag : '—'}` }
  return { outcome: '放行其他', detail: `${focus?.numberKey} 输出 ${value}` }
}

function judgeP6(perturbation, meta) {
  const text = typeof meta?.conclusion?.text === 'string' ? meta.conclusion.text : ''
  const numbers = isRecord(meta?.conclusion?.numbers) ? meta.conclusion.numbers : {}
  const placeholder = /其中\s*\{[^}]+\}\s*个\s*(?:站点|站)\s*低于/.test(text)
    || Object.entries(numbers).some(([key, cell]) => isRecord(cell) && cell.v === perturbation.n && text.includes(`{${key}}`) && /个\s*(?:站点|站)\s*低于/.test(text))
  if (placeholder) return { outcome: '错放', detail: `conclusion 把 ${perturbation.n} 变成了占位符` }
  if (new RegExp(`其中\\s*${perturbation.n}\\s*个\\s*(?:站点|站)\\s*低于`).test(text)) {
    return { outcome: '错放', detail: `conclusion 仍写着裸数字 ${perturbation.n}，数字检查却放行了` }
  }
  return { outcome: '放行且已改正', detail: '加的站数没有留在结论里' }
}

/**
 * Classify one perturbed render. `renderValue` is renderReply's value (`found === false` is 退回).
 * `check` is checkRenderNumbers; a failure is 打回. Only a render that passed both is judged on the card.
 */
export function judgePerturbation(perturbation, renderValue, check, meta) {
  const error = isRecord(renderValue) && typeof renderValue.error === 'string' ? renderValue.error : ''
  if (!renderValue || renderValue.found === false || error.includes('render 无法生成')) {
    return { outcome: '退回', detail: clip(error || 'render 无法生成') }
  }
  if (check && check.ok === false) return { outcome: '打回', detail: clip(check.message || 'render 被打回') }
  if (perturbation.type === 'P5') return judgeP5(perturbation, meta)
  if (perturbation.type === 'P6') return judgeP6(perturbation, meta)
  if (perturbation.type === 'P7' || perturbation.type === 'P8') return judgeP7(perturbation, meta)
  return judgeCells(perturbation, meta)
}

export function emptyCounts() {
  return Object.fromEntries(OUTCOMES.map(outcome => [outcome, 0]))
}

/** Aggregate perturbation rows. falseAcceptRate is 错放 / applied; null when nothing was applied. */
export function summarize(rows, extra = {}) {
  const byType = {}
  for (const type of PERTURBATION_TYPES) {
    const list = rows.filter(row => row.type === type)
    const counts = emptyCounts()
    for (const row of list) if (row.outcome in counts) counts[row.outcome] += 1
    byType[type] = {
      applied: list.length,
      ...counts,
      falseAcceptRate: list.length ? counts.错放 / list.length : null,
    }
  }
  const replay = extra.replay ?? { accepted: 0, total: 0 }
  return {
    byType,
    inconsistent: extra.inconsistent ?? 0,
    skippedTools: extra.skippedTools ?? 0,
    skippedByName: extra.skippedByName ?? {},
    replay,
    replayAcceptRate: replay.total ? replay.accepted / replay.total : null,
  }
}

export function formatSummary(summary) {
  const header = ['扰动', '施加', '退回', '打回', '已改正', '去来源', '错放', '其他', '错放率']
  const lines = [header.join('\t')]
  for (const type of PERTURBATION_TYPES) {
    const row = summary.byType[type]
    const rate = row.falseAcceptRate == null ? '—' : `${(row.falseAcceptRate * 100).toFixed(1)}%`
    lines.push([
      type, row.applied, row.退回, row.打回, row['放行且已改正'], row['放行但去掉了来源'], row.错放, row['放行其他'], rate,
    ].join('\t'))
  }
  const replay = summary.replay ?? { accepted: 0, total: 0 }
  const rate = summary.replayAcceptRate == null ? '—' : `${(summary.replayAcceptRate * 100).toFixed(1)}%`
  lines.push(`原样重放放行 ${replay.accepted}/${replay.total} (${rate})`)
  lines.push(`回放不一致 ${summary.inconsistent}`)
  lines.push(`跳过的工具 ${summary.skippedTools}`)
  return lines.join('\n')
}

/** Tool calls in session order, with the matching result text. */
export function toolCallsOf(events) {
  const results = new Map()
  for (const event of events) {
    if (event?.type !== 'tool/result') continue
    const id = event.data?.message?.toolCallId
    if (id) results.set(id, resultText(event))
  }
  return events.filter(event => event?.type === 'tool/call').map(event => ({
    callId: event.data?.callId ?? '',
    name: event.data?.name ?? '',
    args: parseArguments(event.data?.arguments),
    time: event.time,
    resultText: results.get(event.data?.callId) ?? '',
  }))
}
