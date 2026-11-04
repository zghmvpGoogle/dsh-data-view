// Shared session reading, fact scoring, judge prompt/parse, and report math.
// Scoring compares a reply at display precision; the judge only sees the text a reader would.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

export const DEFAULT_SESSIONS_DIR = join(homedir(), '.dsh', 'sessions')
export const REPLY_CHAR_LIMIT = 6000
export const TABLE_ROW_LIMIT = 30
export const SAMPLE_SEED = 20261024
// Phrases the render guard writes. Counted on result text, whether or not the call was later retried.
export const REJECT_PHRASE = 'render 无法生成'
export const NUMBER_REJECT_PHRASE = 'render 被打回'
// The answer reply (DSA_REPLY=answer) and its intent tools refuse with "<tool> 没有生成卡片"; a refusal that names a
// number typed into the conclusion is the v2 counterpart of render's 打回.
export const ANSWER_REJECT_PHRASE = '没有生成卡片'
export const ANSWER_NUMBER_REJECT_PHRASE = '直接写了数'
// Two han + three digits + 站, e.g. 天河001站. Digits inside a station name are not data.
// A comparison word is not a district: 不低于100站数 names no station.
export const STATION_RE = /(?!低于|高于|大于|小于|不足|超过|多于|少于|至少|最多)[\u4e00-\u9fff]{2}\d{3}站/g
// Cards whose meta is the reply, not an intermediate step (tools/src/index.ts ANSWER_CARDS, plus decision_apply).
export const ANSWER_CARD_TOOLS = new Set(['reconcile', 'scheme_diff', 'decision_propose', 'scheme_import', 'decision_apply'])
export const ANSWER_CARD_KINDS = new Set(['dsa/reconcile', 'dsa/diff', 'dsa/proposal', 'dsa/import', 'dsa/health'])
// Provenance blobs are not what the reader sees, and they contain ids that look like numbers.
const SKIP_KEYS = new Set(['traces', 'trace', 'traceIds', 'lineage', 'formula', 'candidates', 'decisionKeys'])

export function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) opts[key] = true
    else { opts[key] = next; i++ }
  }
  return opts
}

export function expandHome(path) {
  if (!path) return path
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  return path
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function asList(value) {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object') {
    for (const key of ['items', 'runs', 'questions', 'scores']) {
      if (Array.isArray(value[key])) return value[key]
    }
  }
  throw new Error('expected a JSON array')
}

export function factsFor(doc, id) {
  if (!doc || id == null) return []
  const entry = doc[id] ?? doc[String(id)]
  if (!entry) return []
  if (Array.isArray(entry)) return entry
  if (Array.isArray(entry.facts)) return entry.facts
  return []
}

export function questionsById(questions) {
  const map = new Map()
  for (const q of asList(questions)) if (q && q.id != null) map.set(String(q.id), q)
  return map
}

/** Half away from zero, via exponential shift so 1.005 → 1.01 and 84.7765 → 84.8. */
export function roundTo(value, decimals) {
  if (!Number.isFinite(value)) return NaN
  const d = Math.trunc(decimals)
  const sign = value < 0 ? -1 : 1
  const abs = Math.abs(value)
  if (d >= 0) return sign * Number(`${Math.round(Number(`${abs}e${d}`))}e-${d}`)
  const factor = 10 ** -d
  return sign * Math.round(abs / factor) * factor
}

export function sameAt(a, b, decimals) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  const d = Math.trunc(decimals)
  if (d >= 0) return roundTo(a, d).toFixed(d) === roundTo(b, d).toFixed(d)
  return roundTo(a, d) === roundTo(b, d)
}

export function median(values) {
  const nums = [...values].filter(v => Number.isFinite(v)).sort((a, b) => a - b)
  if (!nums.length) return null
  const mid = Math.floor(nums.length / 2)
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2
}

export function formatNum(n) {
  if (!Number.isFinite(n)) return '—'
  const rounded = Math.round(n * 100) / 100
  if (Object.is(rounded, -0)) return '0'
  return String(rounded)
}

export function formatPct(rate) {
  if (!Number.isFinite(rate)) return '—'
  return `${formatNum(rate * 100)}%`
}

/** "中位数（最小–最大）". En dash, fullwidth parens, as the report spec writes it. */
export function formatRange(values, fmt = formatNum) {
  const nums = values.filter(v => Number.isFinite(v))
  if (!nums.length) return '—'
  return `${fmt(median(nums))}（${fmt(Math.min(...nums))}–${fmt(Math.max(...nums))}）`
}

export function findSessionFile(sessionsDir, sessionId) {
  const id = basename(String(sessionId || ''))
  if (!id || !sessionsDir) return null
  const names = id.startsWith('session-') ? [id] : [id, `session-${id}`]
  let best = null
  let bestMtime = -1
  let workspaces
  try { workspaces = readdirSync(sessionsDir, { withFileTypes: true }) } catch { return null }
  for (const ws of workspaces) {
    if (!ws.isDirectory()) continue
    for (const name of names) {
      const file = join(sessionsDir, ws.name, name, 'session.v4.jsonl.zstd')
      if (!existsSync(file)) continue
      const mtime = statSync(file).mtimeMs
      if (mtime >= bestMtime) { best = file; bestMtime = mtime }
    }
  }
  return best
}

/** Decompress every frame of a zstd file; dsh appends one frame per write and zlib stops after the first. */
export function zstdDecompressAll(buf) {
  const parts = []
  for (let off = 0; off < buf.length;) {
    const { buffer, engine } = zstdDecompressSync(buf.subarray(off), { info: true })
    parts.push(buffer)
    if (!engine.bytesWritten) break
    off += engine.bytesWritten
  }
  return Buffer.concat(parts)
}

export function readZstdJsonl(file) {
  const events = []
  const lines = zstdDecompressAll(readFileSync(file)).toString('utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    try { events.push(JSON.parse(line)) } catch (err) {
      throw new Error(`${file}:${i + 1}: ${err.message}`)
    }
  }
  return events
}

export function loadSession(sessionsDir, sessionId) {
  const file = findSessionFile(sessionsDir, sessionId)
  if (!file) return null
  return readZstdJsonl(file)
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(part => {
    if (typeof part === 'string') return part
    if (!part || typeof part !== 'object') return ''
    if (part.type && part.type !== 'text') return ''
    return typeof part.text === 'string' ? part.text : ''
  }).filter(Boolean).join('\n')
}

function usageNum(usage, ...keys) {
  for (const key of keys) if (typeof usage?.[key] === 'number' && Number.isFinite(usage[key])) return usage[key]
  return 0
}

export function substitutePlaceholders(text, numbers) {
  if (!text) return ''
  return String(text).replace(/\{([^{}\n]+)\}/g, (all, raw) => {
    const entry = numbers?.[raw.trim()]
    if (!entry || typeof entry !== 'object') return all
    if (typeof entry.text === 'string' && entry.text) return entry.text
    if (typeof entry.v === 'number' && Number.isFinite(entry.v)) return String(entry.v)
    return all
  })
}

export function cellDisplay(cell) {
  if (cell == null) return ''
  if (typeof cell === 'string' || typeof cell === 'number' || typeof cell === 'boolean') return String(cell)
  if (typeof cell === 'object') {
    if (typeof cell.text === 'string' && cell.text) return cell.text
    if (typeof cell.v === 'number' && Number.isFinite(cell.v)) return String(cell.v)
  }
  return ''
}

function normalizeDigits(text) {
  return String(text)
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFF10 + 0x30))
    .replace(/．/g, '.')
    .replace(/％/g, '%')
    .replace(/，/g, ',')
}

export function isPercentText(text) {
  return typeof text === 'string' && /%/.test(normalizeDigits(text))
}

/** Pull numbers out of reader-facing text. Station codes are masked so 001 in 天河001站 is not a value. */
export function parseNumbers(text) {
  if (!text) return []
  const normalized = normalizeDigits(text).replace(STATION_RE, ' ')
  const out = []
  // Not adjacent to letters or digits, so run ids and hex fragments are not values.
  // thousands separators and “−” (U+2212) as the product writes numbers (ui-guidelines 4.11)
  const re = /(?<![A-Za-z0-9.])[+\-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*%?(?![A-Za-z0-9])/g
  for (const match of normalized.matchAll(re)) {
    const raw = match[0]
    const percent = raw.includes('%')
    const value = Number(raw.replace(/[%\s,]/g, '').replace('−', '-'))
    if (!Number.isFinite(value)) continue
    out.push({ value, text: raw.trim(), percent })
  }
  return out
}

function pushNumber(bag, value, text, where, percent) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return
  bag.push({ value, text: text == null ? '' : String(text), where, percent: Boolean(percent) })
}

function addParsed(bag, text, where, forcePercent = false) {
  for (const n of parseNumbers(text)) {
    bag.push({ value: n.value, text: n.text, where, percent: n.percent || forcePercent })
  }
}

function columnIsPercent(column) {
  return /%/.test(normalizeDigits(`${column?.label || ''} ${column?.key || ''}`))
}

function addCell(bag, cell, where, columnPercent) {
  if (cell == null) return
  if (typeof cell === 'number') {
    pushNumber(bag, cell, String(cell), where, columnPercent)
    return
  }
  if (typeof cell === 'string') {
    addParsed(bag, cell, where, columnPercent)
    return
  }
  if (typeof cell !== 'object') return
  const text = typeof cell.text === 'string' ? cell.text : ''
  const percent = isPercentText(text) || columnPercent
  if (typeof cell.v === 'number') pushNumber(bag, cell.v, text, where, percent)
  addParsed(bag, text, where, percent)
}

function walkNumbers(value, where, bag, seen) {
  if (value == null || seen.has(value)) return
  if (typeof value === 'number') { pushNumber(bag, value, '', where, false); return }
  if (typeof value === 'string') { addParsed(bag, value, where, false); return }
  if (typeof value !== 'object') return
  seen.add(value)
  if (!Array.isArray(value) && typeof value.v === 'number' && ('text' in value || 'tag' in value)) {
    addCell(bag, value, where, false)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => walkNumbers(item, `${where}[${i}]`, bag, seen))
    return
  }
  for (const [key, child] of Object.entries(value)) {
    if (SKIP_KEYS.has(key)) continue
    walkNumbers(child, `${where}.${key}`, bag, seen)
  }
}

function collectStrings(value, out, seen) {
  if (value == null || seen.has(value)) return
  if (typeof value === 'string') { out.push(value); return }
  if (typeof value !== 'object') return
  seen.add(value)
  if (Array.isArray(value)) { value.forEach(item => collectStrings(item, out, seen)); return }
  for (const [key, child] of Object.entries(value)) {
    if (SKIP_KEYS.has(key)) continue
    collectStrings(child, out, seen)
  }
}

export function stationsInText(text) {
  return String(text || '').match(STATION_RE) || []
}

export function stationsOfTable(table) {
  const names = []
  for (const row of table.rows || []) {
    for (const cell of Object.values(row)) names.push(...stationsInText(cellDisplay(cell)))
  }
  return [...new Set(names)]
}

function normalizeTable(comp) {
  // A title that gives the unit（%）makes every column a percent column.
  const titlePercent = /[（(]\s*%\s*[)）]/.test(normalizeDigits(comp.title || ''))
  const columns = (comp.columns || []).map(c => ({ key: c.key, label: c.label || c.key, percent: titlePercent || columnIsPercent(c) }))
  return { title: comp.title || '', columns, rows: comp.rows || [] }
}

function cardTables(card) {
  const meta = card.meta || {}
  if (meta.kind === 'dsa/reconcile' && Array.isArray(meta.rows)) {
    return [{
      title: '对账差异',
      columns: [
        { key: 'name', label: '站点' },
        { key: 'field', label: '字段' },
        { key: 'engine', label: '引擎' },
        { key: 'official', label: '官方' },
        { key: 'delta', label: '差异' },
        { key: 'cause', label: '原因' },
      ],
      rows: meta.rows.map(row => ({
        name: row.name || row.station || '',
        field: row.field || '',
        engine: row.engine || '',
        official: row.official || '',
        delta: row.delta || '',
        cause: row.cause || '',
      })),
    }]
  }
  if (meta.kind === 'dsa/proposal') {
    const tables = []
    for (const eng of meta.proposal?.impact?.engine || []) {
      if (!Array.isArray(eng.rows) || !eng.rows.length) continue
      tables.push({
        title: `提案影响${eng.city ? ` ${eng.city}` : ''}`,
        columns: [{ key: 'name', label: '站点' }],
        rows: eng.rows.map(row => ({ name: row.name || row.station || '' })),
      })
    }
    return tables
  }
  return []
}

function renderNotes(meta) {
  const lines = []
  for (const item of meta.assumptions || []) if (item?.text) lines.push(item.text)
  for (const item of meta.risks || []) {
    const line = [item?.title, item?.detail].filter(Boolean).join('：')
    if (line) lines.push(line)
  }
  return lines.join('\n')
}

export function extractSession(events) {
  const tools = {}
  const calls = new Map()
  const tokens = { input: 0, cacheRead: 0, output: 0, total: 0 }
  const renders = []
  const cards = []
  let rejects = 0
  let numberRejects = 0
  let body = ''

  for (const ev of events || []) {
    if (ev?.type === 'tool/call') {
      const call = ev.data || {}
      if (call.callId) calls.set(call.callId, call)
      const name = call.name || 'unknown'
      tools[name] = (tools[name] || 0) + 1
    }
  }
  for (const ev of events || []) {
    if (ev?.type === 'tool/result') {
      const data = ev.data || {}
      const message = data.message || {}
      const text = contentText(message.content)
      if (text.includes(REJECT_PHRASE)) rejects++
      if (text.includes(NUMBER_REJECT_PHRASE)) numberRejects++
      if (text.includes(ANSWER_REJECT_PHRASE)) {
        if (text.includes(ANSWER_NUMBER_REJECT_PHRASE)) numberRejects++
        else rejects++
      }
      const call = calls.get(message.toolCallId)
      const name = call?.name
      const meta = data.meta || message.meta
      const isError = message.isError === true || data.isError === true
      // A rejected render is not part of the reply, even if a stale meta rode along.
      if (isError || !meta) continue
      if (name === 'render' || meta.kind === 'dsa/render') {
        const numbers = meta.conclusion?.numbers || {}
        renders.push({
          conclusionText: substitutePlaceholders(meta.conclusion?.text || '', numbers),
          conclusionRaw: meta.conclusion?.text || '',
          numbers,
          tables: (meta.evidence || []).filter(comp => comp?.type === 'table').map(normalizeTable),
          other: (meta.evidence || []).filter(comp => comp && comp.type !== 'table'),
          notes: renderNotes(meta),
          meta,
        })
      } else if (ANSWER_CARD_TOOLS.has(name) || ANSWER_CARD_KINDS.has(meta.kind)) {
        cards.push({ tool: name || meta.kind, meta })
      }
    }
    if (ev?.type === 'assistant/message') {
      const data = ev.data || {}
      const text = contentText(data.message?.content)
      if (text.trim()) body = text
      const usage = data.usage || data.message?.usage
      if (usage) {
        tokens.input += usageNum(usage, 'inputTokens', 'input')
        tokens.cacheRead += usageNum(usage, 'cacheReadTokens', 'cacheRead')
        tokens.output += usageNum(usage, 'outputTokens', 'output')
        tokens.total += usageNum(usage, 'totalTokens', 'total')
      }
    }
  }
  // the reply's own time: the first turn's start to the last turn's end, without the batch's page waits and screenshots
  const turnStart = (events || []).find(ev => ev?.type === 'turn/start')?.time
  const turnEnd = (events || []).filter(ev => ev?.type === 'turn/end').at(-1)?.time
  const turnSeconds = Number.isFinite(turnStart) && Number.isFinite(turnEnd) && turnEnd >= turnStart ? (turnEnd - turnStart) / 1000 : null
  return { tools, rejects, numberRejects, tokens, renders, cards, body, turnSeconds }
}

export function allTables(extracted) {
  const tables = []
  for (const render of extracted.renders || []) tables.push(...(render.tables || []))
  for (const card of extracted.cards || []) tables.push(...cardTables(card))
  return tables
}

export function collectNumbers(extracted) {
  const bag = []
  for (const render of extracted.renders || []) {
    for (const [key, entry] of Object.entries(render.numbers || {})) {
      const where = `conclusion.numbers:${key}`
      const text = typeof entry?.text === 'string' ? entry.text : ''
      const percent = isPercentText(text)
      if (entry && typeof entry.v === 'number') pushNumber(bag, entry.v, text, where, percent)
      addParsed(bag, text, where, percent)
    }
    for (const table of render.tables || []) {
      const percentCol = new Map((table.columns || []).map(c => [c.key, Boolean(c.percent)]))
      for (const row of table.rows || []) {
        for (const [key, cell] of Object.entries(row)) {
          addCell(bag, cell, `table:${table.title}/${key}`, percentCol.get(key) || false)
        }
      }
    }
    for (const comp of render.other || []) walkNumbers(comp, `evidence:${comp.type || comp.title || 'component'}`, bag, new Set())
    addParsed(bag, render.conclusionText, 'conclusion', false)
    addParsed(bag, render.notes, 'render.notes', false)
  }
  for (const card of extracted.cards || []) {
    walkNumbers(card.meta, `card:${card.tool}`, bag, new Set())
  }
  addParsed(bag, extracted.body, 'body', false)
  return bag
}

function readingParts(extracted) {
  const parts = []
  for (const render of extracted.renders || []) {
    if (render.conclusionText) parts.push({ where: 'conclusion', text: render.conclusionText })
    for (const table of render.tables || []) {
      const cells = []
      for (const col of table.columns || []) if (col.label) cells.push(col.label)
      for (const row of table.rows || []) for (const cell of Object.values(row)) cells.push(cellDisplay(cell))
      parts.push({ where: `table:${table.title}`, text: cells.join('\n') })
    }
    if (render.notes) parts.push({ where: 'render.notes', text: render.notes })
  }
  for (const card of extracted.cards || []) {
    const strings = []
    collectStrings(card.meta, strings, new Set())
    if (strings.length) parts.push({ where: `card:${card.tool}`, text: strings.join('\n') })
  }
  if (extracted.body) parts.push({ where: 'body', text: extracted.body })
  return parts
}

function stationCorpus(extracted) {
  const names = new Set()
  const add = text => { for (const name of stationsInText(text)) names.add(name) }
  for (const render of extracted.renders || []) add(render.conclusionText)
  for (const table of allTables(extracted)) for (const name of stationsOfTable(table)) names.add(name)
  // a card is the reply too (the health card names the stations in its findings)
  for (const card of extracted.cards || []) {
    const strings = []
    collectStrings(card.meta, strings, new Set())
    add(strings.join('\n'))
  }
  add(extracted.body)
  return names
}

function numberMatch(bag, fact) {
  const decimals = fact.decimals ?? 0
  const target = fact.value
  for (const n of bag) {
    if (sameAt(n.value, target, decimals)) return n
    // percent facts store a ratio; a reply may show value×100 at decimals−2 places.
    if (fact.percent && n.percent && sameAt(n.value, target * 100, decimals - 2)) return n
  }
  return null
}

const REGION_RE = /广州-[A-D]/g

/** Decimals a reply number is shown with. */
function shownDecimals(n) {
  const text = normalizeDigits(n.text || String(n.value)).replace(/[%\s,]/g, '')
  const dot = text.indexOf('.')
  return dot < 0 ? 0 : text.length - dot - 1
}

/** As numberMatch, but a number shown with more decimals than the fact is compared at its own precision (78.65 for 78.6462). */
function shownMatch(bag, fact) {
  const decimals = fact.decimals ?? 0
  return numberMatch(bag, fact) || bag.find(n => {
    const d = shownDecimals(n)
    if (d <= decimals) return false
    return sameAt(n.value, fact.value, d) || (fact.percent && n.percent && sameAt(n.value, fact.value * 100, d))
  }) || null
}

/** As shownMatch, but a number shown with fewer decimals than the fact is compared at its own precision (1.13% for 1.126%); two significant digits at least. */
function roundedMatch(bag, fact) {
  return bag.find(n => {
    const d = shownDecimals(n)
    const digits = normalizeDigits(n.text || String(n.value)).replace(/[^\d]/g, '').replace(/^0+/, '')
    if (digits.length < 2) return false
    return sameAt(n.value, fact.value, d) || (fact.percent && n.percent && sameAt(n.value, fact.value * 100, d))
  }) || null
}

/** Text cells that can name a row (区域、站点、考核项): not a bare number or amount. A single capital is a 难度/区域 grade. */
function rowLabels(row) {
  return Object.values(row).map(cell => cellDisplay(cell).trim())
    .filter(text => (text.length >= 2 || /^[A-Z]$/.test(text)) && !/^[\s\d.,%+\-–—−元分单人次天个]*$/u.test(text))
}

/**
 * How well a row label names the key, 0 for not at all: the whole label in the key; a capital after 难度/区域/档/组/类/级
 * (站点难度A); or the label's tail of three or more characters with two han (骑手逆行率 for 9月逆行率), scored lower.
 */
function labelScore(label, key) {
  if (/^[A-Z]$/.test(label)) return new RegExp(`(?:难度|区域|档|组|类|级)\\s*${label}(?![A-Za-z])`).test(key) ? 100 + 1 : 0
  if (key.includes(label)) return 100 + label.length
  for (let start = 1; start <= label.length - 3; start++) {
    const tail = label.slice(start)
    if ((tail.match(/[\u4e00-\u9fff]/gu) || []).length >= 2 && key.includes(tail)) return tail.length
  }
  return 0
}

function rowNumbers(table, row) {
  const percentCol = new Map((table.columns || []).map(c => [c.key, Boolean(c.percent)]))
  const bag = []
  for (const [key, cell] of Object.entries(row)) addCell(bag, cell, key, percentCol.get(key) || false)
  return bag
}

const CLAUSE_SPLIT = /[。；;！!？?\n，,、]/u

/**
 * Clauses of the reply's prose and card summaries: a number is read with the names in its own clause. A conclusion
 * clause also carries the values of its placeholders, at the precision the tool returned them.
 */
function replyClauses(extracted) {
  const clauses = []
  const addText = (text, values = []) => { if (String(text).trim()) clauses.push({ text: String(text), values }) }
  for (const render of extracted.renders || []) {
    const numbers = render.numbers || {}
    for (const raw of String(render.conclusionRaw || render.conclusionText || '').split(CLAUSE_SPLIT)) {
      const values = [...raw.matchAll(/\{([^{}\n]+)\}/g)].map(m => numbers[m[1].trim()])
        .filter(entry => entry && typeof entry.v === 'number')
      addText(substitutePlaceholders(raw, numbers), values)
    }
    for (const part of String(render.notes || '').split(CLAUSE_SPLIT)) addText(part)
  }
  const texts = (extracted.cards || []).map(card => cardSummary(card).split('\n').filter(line => !line.startsWith('|')).join('\n'))
  texts.push(extracted.body || '')
  for (const text of texts) for (const part of text.split(CLAUSE_SPLIT)) addText(part)
  return clauses
}

/**
 * The number check held to where the number sits (a lower bound next to the plain check, which takes the number from
 * anywhere in the reply):
 * - the key names a row of a table (区域、站点、考核项; per table the best such name, see labelScore): the number must be in
 *   that row, in a clause of the prose that names it, or in a column whose name holds the row name and more (row 虚假点送达,
 *   column 虚假点送达率);
 * - the key names only a station or region: in a clause naming it, else in a column the key names (改前奖金 → 奖金);
 * - the key names nothing the reply has: anywhere, as the plain check.
 * When the plain check found the number at full precision, a rounded display of it (1.13% for 1.126%) counts where it sits.
 */
function strictNumber(fact, ctx, exact = false) {
  const key = String(fact.key ?? '')
  const match = bag => shownMatch(bag, fact) || (exact ? roundedMatch(bag, fact) : null)
  const anchors = new Set([...stationsInText(key), ...(key.match(REGION_RE) || [])])
  const rowAnchors = []
  for (const table of ctx.tables) {
    const named = [...new Set((table.rows || []).flatMap(rowLabels))]
      .map(label => ({ label, score: labelScore(label, key) })).filter(x => x.score > 0)
    if (!named.length) continue
    const anchor = named.sort((a, b) => b.score - a.score || b.label.length - a.label.length)[0].label
    rowAnchors.push(anchor)
    anchors.add(anchor)
    for (const row of table.rows || []) {
      if (rowLabels(row).includes(anchor) && match(rowNumbers(table, row))) return { pass: true, mode: 'row', anchor }
    }
  }
  const names = [...anchors]
  const near = ctx.clauses.filter(clause => names.some(name => clause.text.includes(name)))
  const bag = []
  for (const clause of near) {
    addParsed(bag, clause.text, 'clause', false)
    for (const entry of clause.values) pushNumber(bag, entry.v, entry.text, 'clause', isPercentText(entry.text))
  }
  if (match(bag)) return { pass: true, mode: 'clause', anchor: names.join('、') }
  const columnBag = []
  for (const table of ctx.tables) {
    const percentCol = new Map((table.columns || []).map(c => [c.key, Boolean(c.percent)]))
    for (const col of table.columns || []) {
      if (!col.label || col.label.length < 2 || !key.includes(col.label)) continue
      if (rowAnchors.length && !rowAnchors.some(anchor => col.label.length > anchor.length && col.label.includes(anchor))) continue
      for (const row of table.rows || []) addCell(columnBag, row[col.key], col.label, percentCol.get(col.key) || false)
    }
  }
  if (columnBag.length) return { pass: Boolean(match(columnBag)), mode: 'column', anchor: names.join('、') || null }
  if (rowAnchors.length) return { pass: false, mode: 'row', anchor: names.join('、') }
  if (names.length) return { pass: false, mode: 'clause', anchor: names.join('、') }
  return { pass: Boolean(shownMatch(ctx.bag, fact)), mode: 'unlocalized', anchor: null }
}

function textMatch(parts, value) {
  const needle = String(value ?? '')
  if (!needle) return null
  for (const part of parts) if (part.text.includes(needle)) return part
  return null
}

function orderMatch(parts, values) {
  let partIndex = 0
  let offset = 0
  const hits = []
  for (const value of values) {
    let hit = null
    for (let i = partIndex; i < parts.length; i++) {
      const from = i === partIndex ? offset : 0
      const at = parts[i].text.indexOf(value, from)
      if (at >= 0) {
        hit = { where: parts[i].where, at }
        partIndex = i
        offset = at + value.length
        break
      }
    }
    if (!hit) return { pass: false, missing: value, hits }
    hits.push(hit)
  }
  return { pass: true, hits }
}

function judgeFact(fact, ctx) {
  const key = fact.key ?? ''
  const type = fact.type
  if (type === 'number') {
    if (typeof fact.value !== 'number') return { key, pass: false, found: { where: null, detail: 'fact has no numeric value' } }
    const hit = numberMatch(ctx.bag, fact)
    const strict = strictNumber(fact, ctx, Boolean(hit))
    if (!hit) return { key, pass: false, strict, found: { where: null, detail: 'no number at display precision' } }
    return { key, pass: true, strict, found: { where: hit.where, detail: hit.text || String(hit.value) } }
  }
  if (type === 'text') {
    const hit = textMatch(ctx.parts, fact.value)
    if (!hit) return { key, pass: false, found: { where: null, detail: 'text not in reply' } }
    return { key, pass: true, found: { where: hit.where, detail: String(fact.value) } }
  }
  if (type === 'stations') {
    const wanted = [...new Set((fact.values || []).map(v => String(v).trim()).filter(Boolean))]
    // a name not shaped like 天河001站 (官方多出站) is looked for as text
    const plain = name => !/^[一-鿿]{2}\d{3}站$/u.test(name)
    const missing = wanted.filter(name => !ctx.stations.has(name) && !(plain(name) && ctx.parts.some(part => part.text.includes(name))))
    const covering = ctx.tables.filter(table => {
      const have = new Set(stationsOfTable(table))
      const text = (table.rows || []).flatMap(row => Object.values(row).map(cellDisplay))
      return wanted.every(name => have.has(name) || (plain(name) && text.includes(name)))
    })
    // Same-table extras are the names a reader sees beyond the expected set. Tightest table wins.
    let extra = null
    let where = null
    if (covering.length) {
      covering.sort((a, b) => stationsOfTable(a).length - stationsOfTable(b).length)
      const best = covering[0]
      const have = stationsOfTable(best)
      extra = have.filter(name => !wanted.includes(name)).length
      where = `table:${best.title}`
    } else if (!missing.length) {
      // Not together in one table: still say which reply part each name was read from.
      const wheres = wanted.map(name => ctx.parts.find(part => part.text.includes(name))?.where || 'reply')
      where = [...new Set(wheres)].join('+')
    }
    if (missing.length) return { key, pass: false, found: { where, extra, detail: `missing: ${missing.join('、')}` } }
    return { key, pass: true, found: { where, extra, detail: wanted.join('、') } }
  }
  if (type === 'ordered') {
    const values = (fact.values || []).map(v => String(v))
    if (values.some(v => !v)) return { key, pass: false, found: { where: null, detail: 'empty ordered value' } }
    const hit = orderMatch(ctx.parts, values)
    if (!hit.pass) return { key, pass: false, found: { where: null, detail: `missing or out of order: ${hit.missing}` } }
    return { key, pass: true, found: { where: hit.hits.map(h => h.where).join(' → '), detail: values.join(' → ') } }
  }
  return { key, pass: false, found: { where: null, detail: `unknown fact type: ${type}` } }
}

export function judgeFacts(extracted, facts) {
  const ctx = {
    bag: collectNumbers(extracted),
    parts: readingParts(extracted),
    tables: allTables(extracted),
    stations: stationCorpus(extracted),
    clauses: replyClauses(extracted),
  }
  return (facts || []).map(fact => judgeFact(fact, ctx))
}

export function emptyStats(run = {}) {
  return {
    tools: {},
    toolCalls: 0,
    rejects: 0,
    numberRejects: 0,
    tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
    seconds: numberOrNull(run.seconds),
    ended: run.ended === true,
    envFault: run.envFault === true,
  }
}

function numberOrNull(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export function statsFrom(extracted, run = {}) {
  const toolCalls = Object.values(extracted.tools).reduce((sum, n) => sum + n, 0)
  return {
    tools: extracted.tools,
    toolCalls,
    rejects: extracted.rejects,
    numberRejects: extracted.numberRejects,
    tokens: extracted.tokens,
    seconds: numberOrNull(run.seconds),
    turnSeconds: extracted.turnSeconds ?? null,
    ended: run.ended === true,
    envFault: run.envFault === true,
  }
}

export function scoreRun(run, { facts, sessionsDir }) {
  const base = { name: run.name, id: run.id, rep: run.rep, sessionId: run.sessionId }
  const list = facts || []
  const failed = (reason) => ({
    ...base,
    error: reason,
    facts: list.map(fact => ({ key: fact.key, pass: false, found: { where: null, detail: reason } })),
    factsPass: 0,
    factsTotal: list.length,
    stats: emptyStats(run),
  })
  let events
  try { events = loadSession(sessionsDir, run.sessionId) } catch (err) {
    return failed(err.message)
  }
  if (!events) return failed(`session not found: ${run.sessionId}`)
  const extracted = extractSession(events)
  const judged = judgeFacts(extracted, list)
  return {
    ...base,
    facts: judged,
    factsPass: judged.filter(f => f.pass).length,
    // number facts held to their row or sentence; other fact types count as judged
    factsStrictPass: judged.filter(f => (f.strict ? f.strict.pass : f.pass)).length,
    factsTotal: list.length,
    stats: statsFrom(extracted, run),
  }
}

export function tableMarkdown(table, maxRows = TABLE_ROW_LIMIT) {
  const columns = table.columns?.length
    ? table.columns
    : Object.keys(table.rows?.[0] || {}).map(key => ({ key, label: key }))
  const header = columns.map(c => c.label || c.key)
  const lines = []
  if (table.title) lines.push(`### ${table.title}`)
  if (!header.length) return lines.join('\n')
  const cell = value => cellDisplay(value).replace(/\|/g, '\\|').replace(/\n/g, ' ')
  lines.push(`| ${header.join(' | ')} |`)
  lines.push(`| ${header.map(() => '---').join(' | ')} |`)
  const rows = (table.rows || []).slice(0, maxRows)
  for (const row of rows) lines.push(`| ${columns.map(c => cell(row[c.key])).join(' | ')} |`)
  const more = (table.rows || []).length - rows.length
  if (more > 0) lines.push(`… ${more} more rows`)
  return lines.join('\n')
}

function componentText(comp) {
  if (!comp || typeof comp !== 'object') return ''
  if (comp.type === 'table') return tableMarkdown(comp)
  const lines = []
  if (comp.title) lines.push(`### ${comp.title}`)
  if (comp.type === 'distribution') {
    for (const bucket of comp.buckets || []) lines.push(`${bucket.label}: ${bucket.count}`)
  } else if (comp.type === 'bars') {
    for (const row of comp.rows || []) lines.push(`${row.label}: ${cellDisplay(row.actual)} / ${cellDisplay(row.target)}`)
  } else {
    const strings = []
    collectStrings(comp, strings, new Set())
    if (strings.length) lines.push(strings.slice(0, 40).join('；'))
  }
  return lines.join('\n')
}

export function cardSummary(card) {
  const meta = card.meta || {}
  if (meta.kind === 'dsa/reconcile') {
    const lines = [`对账：一致 ${meta.agreed ?? '?'}/${meta.stations ?? '?'}，一致率 ${meta.rate ?? '?'}，差异 ${meta.totalDiffs ?? '?'}`]
    if (meta.byCause?.length) lines.push(`按原因：${meta.byCause.map(c => `${c.cause} ${c.count}`).join('，')}`)
    const table = cardTables(card)[0]
    if (table) lines.push(tableMarkdown(table))
    return lines.join('\n')
  }
  if (meta.kind === 'dsa/proposal') {
    const p = meta.proposal || {}
    const lines = [`提案 ${p.key || ''}（${p.status || ''}）：${p.feedback || ''}`]
    if (p.after?.decision) lines.push(`修改后：${p.after.decision}`)
    for (const table of cardTables(card)) lines.push(tableMarkdown(table))
    return lines.join('\n')
  }
  if (meta.kind === 'dsa/diff') {
    const lines = [`方案对比 ${meta.from || ''} → ${meta.to || ''}`]
    for (const change of (meta.changes || []).slice(0, 30)) lines.push(`${change.type || ''} ${change.target || ''}：${change.before || ''} → ${change.after || ''}`)
    if (meta.impact) lines.push(`影响对象 ${meta.impact.objects ?? ''}，降级 ${meta.impact.gradeDown ?? ''}，升级 ${meta.impact.gradeUp ?? ''}`)
    return lines.join('\n')
  }
  if (meta.kind === 'dsa/health') {
    // the health card is the reply to a data check: its findings, problems first
    const order = { fail: 0, warning: 1, pass: 2 }
    const checks = [...(meta.checks || [])].sort((a, b) => (order[a.state] ?? 3) - (order[b.state] ?? 3))
    return [`数据体检 ${meta.batch || ''} ${meta.coverage || ''}`.trim(), ...checks.map(c => `${c.name}（${c.state}）：${c.detail || ''}`)].join('\n')
  }
  if (meta.kind === 'dsa/import') {
    const lines = [`导入 ${meta.file || ''} ${meta.version || ''}，块 ${meta.blocks ?? ''}`]
    for (const issue of (meta.issues || []).slice(0, 20)) lines.push(`#${issue.id} ${issue.kind} ${issue.problem || ''}`)
    return lines.join('\n')
  }
  const strings = []
  collectStrings(meta, strings, new Set())
  return strings.slice(0, 40).join('\n')
}

/** Reader-facing reply, capped so a judge batch stays inside the prompt. */
export function replyDocument(extracted, { maxChars = REPLY_CHAR_LIMIT, maxRows = TABLE_ROW_LIMIT } = {}) {
  const chunks = []
  for (const render of extracted.renders || []) {
    if (render.conclusionText) chunks.push(render.conclusionText)
    for (const table of render.tables || []) chunks.push(tableMarkdown(table, maxRows))
    for (const comp of render.other || []) {
      const text = componentText(comp)
      if (text) chunks.push(text)
    }
    if (render.notes) chunks.push(render.notes)
  }
  for (const card of extracted.cards || []) {
    const text = cardSummary(card)
    if (text) chunks.push(text)
  }
  if (extracted.body) chunks.push(extracted.body)
  let text = chunks.filter(Boolean).join('\n\n')
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n…（答复已截断）`
  return text
}

export const JUDGE_RULES = `你是对话评测的判分员。只按 expected 要点判，不要用要点之外的标准，也不要因为文笔扣分。
规则：
- 只判给出的要点。每个要点 pass 为 true 或 false。
- “说明数据没有/做不到”类要点：答复没有编造数字，并且把做不到的原因说清楚，才算过。编了数，或只说“无法回答”但没说清原因，判 fail。
- 不懂或拿不准的地方判 fail，并在 reason 里说明不懂在哪里。
- 不要使用工具，不要读文件，只根据下面给出的题目和答复判。
- 只输出 JSON 数组，不要 markdown 代码块，不要其他文字。name 必须与给出的 name 完全一致，point 必须与要点原文完全一致。
格式：[{"name":"...","items":[{"point":"...","pass":true,"reason":"..."}]}]`

export function judgeNameOf(run) {
  return `${run.name}#${run.rep}`
}

/** With reference facts the judge can check the points that compare with the engine (不漏不多, 与引擎一致). */
export const REFERENCE_RULE = '- 给了“参考事实”时，它是引擎和数仓算出的正确结果（合成数据）：要点里“不漏不多”“与引擎结果一致”“数字正确”按它核对，答复里的数按显示精度四舍五入后相同就算一致；参考事实没有覆盖的要点照常判。'

/** One reference fact as the judge reads it: stations joined, numbers at their decimals (percents as %). */
export function referenceLine(fact) {
  const shown = v => {
    if (typeof v !== 'number') return String(v)
    const d = fact.decimals ?? 2
    return fact.percent ? `${(v * 100).toFixed(Math.max(0, d - 2))}%` : v.toFixed(d)
  }
  const value = fact.type === 'stations' ? (fact.values.length ? fact.values.join('、') : '（没有）')
    : fact.type === 'ordered' ? fact.values.join(' > ')
      : shown(fact.value)
  return `- ${fact.key}：${value}`
}

export function buildJudgePrompt(answers) {
  const blocks = answers.map((answer, i) => [
    `## 回答 ${i + 1}`,
    `name: ${answer.judgeName}`,
    `题目：${answer.question}`,
    '要点：',
    ...answer.expected.map((point, j) => `${j + 1}. ${point}`),
    ...(answer.reference?.length ? ['参考事实：', ...answer.reference.map(referenceLine)] : []),
    '答复：',
    answer.reply || '（没有答复）',
  ].join('\n'))
  const rules = answers.some(answer => answer.reference?.length) ? JUDGE_RULES.replace('\n格式：', `\n${REFERENCE_RULE}\n格式：`) : JUDGE_RULES
  return `${rules}\n\n${blocks.join('\n\n')}`
}

function asBool(value) {
  if (value === true || value === false) return value
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase()
    if (['true', 'pass', 'yes', '通过', '是'].includes(s)) return true
    if (['false', 'fail', 'no', '不通过', '否'].includes(s)) return false
  }
  return null
}

function normalizeJudgeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  const name = String(entry.name ?? '').trim()
  if (!name) return null
  const rawItems = entry.items || entry.points || []
  const items = []
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue
    const point = String(item.point ?? item.expected ?? '').trim()
    if (!point) continue
    const pass = asBool(item.pass)
    const reason = String(item.reason ?? '')
    items.push(pass == null ? { point, pass: false, reason: reason ? `无法解析 pass：${reason}` : '无法解析 pass' } : { point, pass, reason })
  }
  return { name, items }
}

/** Last assistant text from a pi --mode json event stream. message_end is authoritative; later events may repeat it. */
export function lastAssistantTextFromJsonl(stdout) {
  let last = ''
  for (const line of String(stdout || '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let ev
    try { ev = JSON.parse(trimmed) } catch { continue }
    if (ev.type !== 'message_end' && ev.type !== 'turn_end' && ev.type !== 'agent_end') continue
    const messages = []
    if (ev.message?.role === 'assistant') messages.push(ev.message)
    if (Array.isArray(ev.messages)) messages.push(...ev.messages.filter(m => m?.role === 'assistant'))
    for (const message of messages) {
      const text = contentText(message.content)
      if (text.trim()) last = text
    }
  }
  return last
}

export function parseJudgeOutput(text) {
  if (!text || !String(text).trim()) return null
  const cleaned = String(text).replace(/^\uFEFF/, '').trim()
  const candidates = [cleaned]
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) candidates.unshift(fenced[1].trim())
  const start = cleaned.indexOf('[')
  const end = cleaned.lastIndexOf(']')
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1))
  const objStart = cleaned.indexOf('{')
  const objEnd = cleaned.lastIndexOf('}')
  if (objStart >= 0 && objEnd > objStart) candidates.push(cleaned.slice(objStart, objEnd + 1))
  // A bracket slice can be an inner array with no name. Keep looking for a named entry.
  let empty = null
  for (const candidate of candidates) {
    let value
    try { value = JSON.parse(candidate) } catch { continue }
    const arr = Array.isArray(value) ? value
      : value && Array.isArray(value.items) && value.name ? [value]
        : value && Array.isArray(value.results) ? value.results
          : null
    if (!arr) continue
    const named = arr.map(normalizeJudgeEntry).filter(Boolean)
    if (named.length) return named
    empty = named
  }
  return empty
}

export function capacityError(text) {
  return /at capacity/i.test(text || '')
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = a + 0x6D2B79F5 | 0
    let t = Math.imul(a ^ a >>> 15, 1 | a)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

/** Stratified by question id. Fixed seed so the 20% human check is the same list every run. */
export function sampleByQuestion(items, rate, seed = SAMPLE_SEED) {
  const rng = mulberry32(seed)
  const groups = new Map()
  for (const item of items) {
    const key = String(item.id ?? '')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  const picked = []
  for (const group of groups.values()) {
    const order = group.map((item, i) => ({ item, i, r: rng() }))
    order.sort((a, b) => a.r - b.r || a.i - b.i)
    const k = Math.round(group.length * rate)
    picked.push(...order.slice(0, k).map(x => x.item))
  }
  return picked
}

export function answerKey(item) {
  return [item?.name ?? '', item?.id ?? '', item?.rep ?? '', item?.sessionId ?? ''].join('\0')
}

function toolCallsOf(stats) {
  if (!stats) return 0
  if (typeof stats.toolCalls === 'number') return stats.toolCalls
  return Object.values(stats.tools || {}).reduce((sum, n) => sum + n, 0)
}

function factRate(item, strict = false) {
  if (item.error) return 0
  if (!item.factsTotal) return 1
  return (strict ? item.factsStrictPass ?? item.factsPass : item.factsPass) / item.factsTotal
}

function pointItems(entry) {
  if (!entry || entry.error || !Array.isArray(entry.items)) return null
  return entry.items
}

function filledPoints(items) {
  return (items || []).filter(item => typeof item.pass === 'boolean')
}

/** Correct = every fact passed, every expected point passed, the turn ended, and the session was readable. */
/** With `strict`, number facts count only when held to their row or sentence (factsStrictPass). */
export function isCorrect(score, points, expected, strict = false) {
  if (!score || score.error) return false
  if (score.stats?.ended !== true) return false
  const passed = strict ? score.factsStrictPass ?? score.factsPass : score.factsPass
  if ((passed ?? 0) !== (score.factsTotal ?? 0)) return false
  const wanted = expected || []
  if (!wanted.length) return true
  if (!points) return false
  const byPoint = new Map(points.filter(p => p?.point).map(p => [p.point, p]))
  return wanted.every(point => byPoint.get(point)?.pass === true)
}

function pointRate(points, expected) {
  const wanted = expected || []
  if (!wanted.length) return 1
  if (!points) return 0
  const byPoint = new Map(points.filter(p => p?.point).map(p => [p.point, p]))
  const judged = wanted.filter(point => typeof byPoint.get(point)?.pass === 'boolean')
  if (!judged.length) return 0
  return judged.filter(point => byPoint.get(point).pass === true).length / wanted.length
}

function humanComplete(checkEntry, expected) {
  if (!checkEntry) return false
  const byPoint = new Map(filledPoints(checkEntry.items).map(p => [p.point, p]))
  return (expected || []).every(point => typeof byPoint.get(point)?.pass === 'boolean')
}

export function compareChecks(judgeItems, checkItems) {
  const judgeBy = new Map()
  for (const item of judgeItems) judgeBy.set(answerKey(item), item)
  const judgeByName = new Map()
  for (const item of judgeItems) {
    const list = judgeByName.get(item.name) || []
    list.push(item)
    judgeByName.set(item.name, list)
  }
  let compared = 0
  let agree = 0
  const disagreements = []
  for (const check of checkItems) {
    let judge = judgeBy.get(answerKey(check))
    if (!judge && check.name && judgeByName.get(check.name)?.length === 1) judge = judgeByName.get(check.name)[0]
    if (!judge) continue
    const piBy = new Map((judge.items || []).map(p => [p.point, p]))
    for (const point of check.items || []) {
      if (typeof point.pass !== 'boolean') continue
      const pi = piBy.get(point.point)
      if (!pi || typeof pi.pass !== 'boolean') continue
      compared++
      if (pi.pass === point.pass) agree++
      else disagreements.push({ name: check.name, id: check.id, rep: check.rep, point: point.point, pi: pi.pass, human: point.pass })
    }
  }
  // Integer compare so 4/5 is not "below 80%" because 0.8 is not a dyadic.
  const below = compared > 0 && agree * 5 < compared * 4
  return { compared, agree, below, disagreements }
}

function groupRows(scores, questions, judgeBy, checkBy, useHuman) {
  const qMap = questionsById(questions)
  return scores.map(score => {
    const q = qMap.get(String(score.id)) || {}
    const expected = q.expected || []
    const judge = judgeBy.get(answerKey(score))
    const check = checkBy.get(answerKey(score))
    const humanJudged = humanComplete(check, expected)
    const points = useHuman ? (humanJudged ? check.items : null) : pointItems(judge)
    return {
      score,
      question: q,
      expected,
      points,
      humanJudged,
      correct: isCorrect(score, points, expected),
      strictCorrect: isCorrect(score, points, expected, true),
      factRate: factRate(score),
      strictFactRate: factRate(score, true),
      pointRate: useHuman && !humanJudged ? null : pointRate(points, expected),
    }
  })
}

function summarize(rows) {
  const n = rows.length
  const correct = rows.filter(r => r.correct).length
  const strictCorrect = rows.filter(r => r.strictCorrect).length
  const pointRows = rows.filter(r => r.pointRate != null)
  return {
    n,
    correct,
    tools: formatRange(rows.map(r => toolCallsOf(r.score.stats))),
    rejects: formatRange(rows.map(r => r.score.stats?.rejects ?? 0)),
    numberRejects: formatRange(rows.map(r => r.score.stats?.numberRejects ?? 0)),
    tokens: formatRange(rows.map(r => (r.score.stats?.tokens?.total ?? 0) / 10000)),
    seconds: formatRange(rows.map(r => r.score.stats?.turnSeconds ?? r.score.stats?.seconds).filter(v => Number.isFinite(v))),
    factRate: formatRange(rows.map(r => r.factRate), formatPct),
    strictFactRate: formatRange(rows.map(r => r.strictFactRate), formatPct),
    pointRate: formatRange(pointRows.map(r => r.pointRate), formatPct),
    right: `${correct}/${n}`,
    strictRight: `${strictCorrect}/${n}`,
  }
}

function table(headers, rows) {
  const head = `| ${headers.join(' | ')} |`
  const sep = `| ${headers.map(() => '---').join(' | ')} |`
  const body = rows.map(row => `| ${row.join(' | ')} |`)
  return [head, sep, ...body].join('\n')
}

function summaryLine(label, summary) {
  return [label, String(summary.n), summary.tools, summary.rejects, summary.numberRejects, summary.tokens, summary.seconds, summary.factRate, summary.strictFactRate, summary.pointRate, summary.right, summary.strictRight]
}

// 按行：数字事实只认它那一行（或同一分句）里的数，是宽判之外的下限
const HEADERS = ['id', '次数', '工具调用', '退回', '数字打回', 'token（万）', '回合耗时（秒）', '事实通过率', '事实通过率（按行）', '要点通过率', '答对', '答对（按行）']

/**
 * `check` is the sampled human check the agreement is measured on; `human`, when given, is a human judgment of every run
 * that replaces pi's points when agreement is below 80% (otherwise only the sampled runs have human points). With
 * `human` and no `judge` (runs after agreement already fell below 80%), every point is the human one.
 */
export function buildReport({ scores, judge, check, human, questions }) {
  const scoreItems = asList(scores).filter(item => item && item.voided !== true && item.stats?.voided !== true)
  const judgeItems = judge ? asList(judge) : []
  const checkItems = check ? asList(check) : []
  const comparison = check ? compareChecks(judgeItems, checkItems) : null
  const humanOnly = !judge && Boolean(human)
  const useHuman = Boolean(comparison?.below) || humanOnly
  const judgeBy = new Map(judgeItems.map(item => [answerKey(item), item]))
  const checkBy = new Map((human ? asList(human) : checkItems).map(item => [answerKey(item), item]))
  const rows = groupRows(scoreItems, questions, judgeBy, checkBy, useHuman)
  const qMap = questionsById(questions)
  const byId = new Map()
  for (const row of rows) {
    const id = String(row.score.id ?? '')
    if (!byId.has(id)) byId.set(id, [])
    byId.get(id).push(row)
  }
  const idOrder = []
  for (const q of asList(questions)) if (byId.has(String(q.id)) && !idOrder.includes(String(q.id))) idOrder.push(String(q.id))
  for (const id of byId.keys()) if (!idOrder.includes(id)) idOrder.push(id)

  const lines = ['以下结果来自合成数据，不是真实经营结果', '']
  if (humanOnly) lines.push('要点全部由 Claude 人工判：pi 判分与人工抽查的一致率已低于 80%，这批运行不再交给 pi。', '')
  lines.push('## 按题目', '')
  lines.push(table(HEADERS, idOrder.map(id => summaryLine(id, summarize(byId.get(id))))))
  lines.push('')

  const bySet = new Map()
  const byKind = new Map()
  for (const row of rows) {
    const q = qMap.get(String(row.score.id)) || row.question || {}
    const set = q.set || 'unknown'
    const kind = q.kind || 'unknown'
    if (!bySet.has(set)) bySet.set(set, [])
    if (!byKind.has(kind)) byKind.set(kind, [])
    bySet.get(set).push(row)
    byKind.get(kind).push(row)
  }
  const setOrder = ['original', 'heldout', ...[...bySet.keys()].filter(k => k !== 'original' && k !== 'heldout')]
  const kindOrder = [...byKind.keys()]
  lines.push('## 按 set', '')
  lines.push(table(['set', ...HEADERS.slice(1)], setOrder.filter(k => bySet.has(k)).map(k => summaryLine(k, summarize(bySet.get(k))))))
  lines.push('')
  lines.push('## 按 kind', '')
  lines.push(table(['kind', ...HEADERS.slice(1)], kindOrder.map(k => summaryLine(k, summarize(byKind.get(k))))))
  lines.push('')

  if (comparison) {
    lines.push('## 抽查一致率', '')
    const pct = comparison.compared ? formatPct(comparison.agree / comparison.compared) : '—'
    lines.push(`一致率：${comparison.agree}/${comparison.compared}（${pct}）`)
    if (comparison.below) lines.push('', 'pi 判分不作数，改用人工判')
    lines.push('', '不一致：')
    if (!comparison.disagreements.length) lines.push('- 无')
    else {
      for (const d of comparison.disagreements) {
        const who = d.name ?? d.id
        lines.push(`- ${who} / ${d.point}：pi ${d.pi ? '通过' : '不通过'}，人工 ${d.human ? '通过' : '不通过'}`)
      }
    }
    lines.push('')
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`
}
