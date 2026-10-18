// List where one city's scheme text differs from another's, with city names masked,
// so a library carried over from another city can account for every difference.
// Usage: node tests/library/scheme-diff.mjs <city> [base=广州]                        same period, another city
//        node tests/library/scheme-diff.mjs <city> --from-period 2026-10 --to-period 2026-11   same city, two months
// The year and month a scheme names itself by are masked too, so a new month does not differ only by its date.
import { buildGolden, loadTree, latestPeriod, periods, units } from './scheme.mjs'

const names = [...new Set(periods().flatMap(period => Object.values(buildGolden(period).cities).flatMap(f => [f.city, ...f.applicable.cities])))]
export const masked = text => (text ?? '').replace(/\s+/g, '').replace(/20\d\d[年-]\d{1,2}月?/g, '{期}').replace(new RegExp(names.join('|'), 'g'), '{城}')

/**
 * A numeric table cell is compared together with its row label and column header:
 * otherwise "70" moving from one grade's safety line to another's cancels out.
 */
function cellKey(block, address, text) {
  const m = /r(\d+)c(\d+)$/.exec(address)
  if (!m || !/^[-\d.,%‰*X×]+$/.test(text)) return text
  const at = (r, c) => masked(block.cells.find(cell => cell.r === r && cell.c === c)?.text)
  return `${text} @ ${at(Number(m[1]), 0)} | ${at(0, Number(m[2]))}`
}

/** Text units grouped under the nearest numbered heading. */
export function sectioned(tree) {
  let section = ''
  return units(tree).map(unit => {
    const block = tree.blocks[Number(/^b(\d+)/.exec(unit.address)[1])]
    if (block.kind === 'heading') section = masked(block.text).slice(0, 20)
    const text = masked(unit.text)
    return { ...unit, section, key: block.kind === 'table' ? cellKey(block, unit.address, text) : text }
  }).filter(unit => unit.key !== '')
}

/**
 * Where `city`'s scheme (in `toPeriod`) differs from `base`'s (in `fromPeriod`). With `base` = `city` and two periods this is
 * the month-to-month change of one city. Both periods default to the newest one.
 */
export function schemeDiff(city, base = '广州', fromPeriod = latestPeriod(), toPeriod = fromPeriod) {
  const a = sectioned(loadTree(base, fromPeriod)), b = sectioned(loadTree(city, toPeriod))
  const count = list => list.reduce((m, u) => m.set(u.key, (m.get(u.key) ?? 0) + 1), new Map())
  const ca = count(a), cb = count(b)
  const only = (list, mine, other) => list.filter(u => {
    const left = (other.get(u.key) ?? 0)
    if (left > 0) { other.set(u.key, left - 1); return false }
    return true
  })
  return { base, city, fromPeriod, toPeriod, removed: only(a, ca, new Map(cb)), added: only(b, cb, new Map(ca)) }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const option = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
  const flagValues = new Set(['--from-period', '--to-period'])
  const [city, baseArg] = args.filter((a, i) => !a.startsWith('--') && !flagValues.has(args[i - 1]))
  const fromPeriod = option('--from-period'), toPeriod = option('--to-period')
  if (!city) { console.error('usage: node tests/library/scheme-diff.mjs <city> [base] [--from-period P --to-period Q]'); process.exit(1) }
  const base = baseArg ?? (fromPeriod || toPeriod ? city : '广州')
  const { removed, added } = schemeDiff(city, base, fromPeriod ?? toPeriod ?? latestPeriod(), toPeriod ?? fromPeriod ?? latestPeriod())
  const from = fromPeriod ?? toPeriod, to = toPeriod ?? fromPeriod
  const tag = (name, period) => (from && from !== to ? `${name} ${period}` : name)
  const sections = [...new Set([...removed, ...added].map(u => u.section))]
  console.log(`${tag(city, to)} 相对 ${tag(base, from)}：${tag(base, from)} 独有 ${removed.length} 处，${tag(city, to)} 独有 ${added.length} 处（城市名、年月已遮盖）`)
  for (const section of sections) {
    console.log(`\n[${section || '（开头）'}]`)
    for (const u of removed.filter(u => u.section === section)) console.log(`  − ${tag(base, from)} ${u.address}  ${u.text.replace(/\s+/g, ' ').slice(0, 140)}`)
    for (const u of added.filter(u => u.section === section)) console.log(`  + ${tag(city, to)} ${u.address}  ${u.text.replace(/\s+/g, ' ').slice(0, 140)}`)
  }
}
