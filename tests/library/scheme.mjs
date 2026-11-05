// Deterministic facts read straight from the parsed scheme trees in reference/<period>/.
// They are the second, model-free extraction path the metric libraries are tested against.
// Run `node tests/library/scheme.mjs --write` to regenerate golden-<period>.json.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const HERE = dirname(fileURLToPath(import.meta.url))

/** Periods that have scheme trees (reference/<period>/), ascending. */
export function periods() {
  const dir = join(ROOT, 'reference')
  return existsSync(dir) ? readdirSync(dir).filter(name => /^\d{4}-\d{2}$/.test(name) && existsSync(join(dir, name))).sort() : []
}

/**
 * The default wherever a period is optional: the newest period with at least one library. A month whose trees arrived
 * but has no library yet (方案已到、库待建) is skipped; with none built at all, the newest period.
 */
export function latestPeriod() {
  const all = periods()
  const built = period => treeCities(period).some(city => existsSync(join(ROOT, 'data/library', period, city, 'library.json')))
  return [...all].reverse().find(built) ?? all.at(-1)
}

/** golden-<period>.json: the model-free answers for one period. */
export const goldenPath = period => join(HERE, `golden-${period}.json`)

/** Drop all whitespace; the PDF parse inserts spaces and line breaks freely. */
export const norm = text => (text ?? '').replace(/\s+/g, '')

const round = value => Number(value.toPrecision(12))

/** Cities that have a parsed scheme tree for the period. */
export function treeCities(period = latestPeriod()) {
  return readdirSync(join(ROOT, 'reference', period)).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort()
}

export function loadTree(city, period = latestPeriod()) {
  return JSON.parse(readFileSync(join(ROOT, 'reference', period, `${city}.json`), 'utf8'))
}

/**
 * Resolve a library source address to the text it points at: `b31` a block,
 * `b22r4c4` a table cell, `b34i2` a list item. A trailing `_n` names a fragment
 * of that unit; it resolves to the whole unit, which must contain the quote.
 */
export function resolve(tree, address) {
  const m = /^b(\d+)(?:r(\d+)c(\d+)|i(\d+))?(?:_\d+)?$/.exec(address)
  const block = m ? tree.blocks[Number(m[1])] : undefined
  if (!block) return undefined
  if (m[2] !== undefined) return block.cells?.find(c => c.r === Number(m[2]) && c.c === Number(m[3]))?.text
  if (m[4] !== undefined) return block.items?.[Number(m[4])]?.text
  if (block.kind === 'list') return block.items.map(item => item.text).join('\n')
  if (block.kind === 'table') return block.cells.map(cell => cell.text).join('\n')
  return block.text
}

/** Every text unit of a tree with its address. */
export function units(tree) {
  return tree.blocks.flatMap((block, i) => {
    if (block.kind === 'table') return block.cells.map(c => ({ address: `b${i}r${c.r}c${c.c}`, text: c.text }))
    if (block.kind === 'list') return block.items.map((item, j) => ({ address: `b${i}i${j}`, text: item.text }))
    return [{ address: `b${i}`, text: block.text }]
  })
}

/** Parse a table value: `88.0%` → 0.88, `10` → 10, `X*0.96` stays text, `-` or empty → null. */
export function parseValue(text) {
  const t = norm(text)
  if (t === '' || t === '-') return null
  const pct = /^(-?\d+(?:\.\d+)?)%$/.exec(t)
  if (pct) return round(Number(pct[1]) / 100)
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t)
  return t
}

/** Every number written in a text; a percentage also counts as its fraction. */
export function numbersIn(text) {
  return [...norm(text).matchAll(/(\d+(?:\.\d+)?)(%)?/g)].flatMap(m => {
    const value = Number(m[1])
    return m[2] ? [value, round(value / 100)] : [value]
  })
}

function tableGrid(block) {
  const rows = []
  for (const cell of block.cells) (rows[cell.r] ??= [])[cell.c] = norm(cell.text)
  return rows
}

function findTable(tree, predicate) {
  const index = tree.blocks.findIndex(block => block.kind === 'table' && predicate(tableGrid(block)))
  return index < 0 ? undefined : { address: `b${index}`, rows: tableGrid(tree.blocks[index]) }
}

const splitCities = text => text.replace(/[()（）]/g, '').split(/[、,，+]/).map(s => s.trim()).filter(Boolean)

/** Facts a metric library for this scheme must agree with. */
export function schemeFacts(tree) {
  const all = units(tree)
  const find = re => all.find(u => re.test(norm(u.text)))

  const applies = find(/^本方案适用于[:：]/)
  const applicable = applies ? splitCities(norm(applies.text).replace(/^本方案适用于[:：]/, '').replace(/[,，]?不包含.*$/, '')) : []

  const pool = find(/当月该城市考核奖金包=/)
  const poolScope = pool ? /基础奖励标准\*(.*?)配送完成单量/.exec(norm(pool.text))?.[1] ?? '' : ''

  const main = findTable(tree, rows => (rows[0]?.[0] ?? '').includes('考核方案'))
  const items = main ? main.rows.slice(2).filter(row => row?.[1]).map(row => ({
    item: row[1], category: row[2], score: row[3].replace(/，/g, ','),
    t0: parseValue(row[4]), t80: parseValue(row[5]), t100: parseValue(row[6]),
  })) : []

  const grade = findTable(tree, rows => ['站点难度', '难度等级'].includes(rows[0]?.[0]))
  const gradeLines = grade ? grade.rows.slice(1).map(row => ({ grade: row[0], target: parseValue(row[1]), safety: parseValue(row[2]) })) : []

  const base = find(/基础奖励标准[:：]\d/)
  const multiples = find(/对应奖励倍数为/)
  const penalty = find(/低于安全线以下的.*强排/)
  const penaltyNums = penalty ? /前(\d+)%.*?扣罚(\d+(?:\.\d+)?)元.*?后(\d+)%.*?扣罚(\d+(?:\.\d+)?)元/.exec(norm(penalty.text)) : null

  // Section numbers come from the raw heading: whitespace separates "4.3" from a title like "2.1km…".
  const sections = tree.blocks.filter(b => b.kind === 'heading')
    .map(b => /^\s*(\d+(?:\.\d+)+|附则\s*\d)(?!\.?\d)/.exec(b.text)?.[1].replace(/\s+/g, ''))
    .filter(Boolean)

  return {
    city: tree.schemeIdentity?.city ?? '',
    applicable: { cities: applicable, address: applies?.address ?? null },
    bonusPool: { cities: splitCities(poolScope), measure: pool && norm(pool.text).includes('配送完成单量') ? '配送完成单量' : null, address: pool?.address ?? null },
    mainTable: { address: main?.address ?? null, items },
    gradeLines: { address: grade?.address ?? null, header: grade?.rows[0]?.[0] ?? null, lines: gradeLines },
    payout: {
      basePerOrder: base ? Number(/基础奖励标准[:：](\d+(?:\.\d+)?)/.exec(norm(base.text))[1]) : null,
      multiples: multiples ? (/对应奖励倍数为([\d、]+)/.exec(norm(multiples.text))?.[1].split('、').map(Number) ?? null) : null,
      penalty: penaltyNums ? { frontShare: round(Number(penaltyNums[1]) / 100), frontRate: Number(penaltyNums[2]), backShare: round(Number(penaltyNums[3]) / 100), backRate: Number(penaltyNums[4]) } : null,
    },
    sections,
    hasWorstShareRule: sections.includes('5.6'),
  }
}

export function buildGolden(period = latestPeriod()) {
  return {
    period,
    source: `reference/${period}`,
    cities: Object.fromEntries(treeCities(period).map(city => [city, schemeFacts(loadTree(city, period))])),
  }
}

if (process.argv.includes('--write')) {
  // --period <p> writes one period; without it every period with trees is rewritten.
  const at = process.argv.indexOf('--period')
  const wanted = at < 0 ? periods() : [process.argv[at + 1]]
  for (const period of wanted) {
    if (!period || !periods().includes(period)) { console.error(`没有 reference/${period ?? '<period>'}/ 下的方案解析树`); process.exit(2) }
    writeFileSync(goldenPath(period), `${JSON.stringify(buildGolden(period), null, 2)}\n`)
    console.log(`wrote ${goldenPath(period)}`)
  }
}
