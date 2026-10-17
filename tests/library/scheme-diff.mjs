// List where one city's scheme text differs from another's, with city names masked,
// so a library carried over from another city can account for every difference.
// Usage: node tests/library/scheme-diff.mjs <city> [base=广州]
import { buildGolden, loadTree, units } from './scheme.mjs'

const names = [...new Set(Object.values(buildGolden().cities).flatMap(f => [f.city, ...f.applicable.cities]))]
const masked = text => (text ?? '').replace(/\s+/g, '').replace(new RegExp(names.join('|'), 'g'), '{城}')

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
function sectioned(tree) {
  let section = ''
  return units(tree).map(unit => {
    const block = tree.blocks[Number(/^b(\d+)/.exec(unit.address)[1])]
    if (block.kind === 'heading') section = masked(block.text).slice(0, 20)
    const text = masked(unit.text)
    return { ...unit, section, key: block.kind === 'table' ? cellKey(block, unit.address, text) : text }
  }).filter(unit => unit.key !== '')
}

export function schemeDiff(city, base = '广州') {
  const a = sectioned(loadTree(base)), b = sectioned(loadTree(city))
  const count = list => list.reduce((m, u) => m.set(u.key, (m.get(u.key) ?? 0) + 1), new Map())
  const ca = count(a), cb = count(b)
  const only = (list, mine, other) => list.filter(u => {
    const left = (other.get(u.key) ?? 0)
    if (left > 0) { other.set(u.key, left - 1); return false }
    return true
  })
  return { base, city, removed: only(a, ca, new Map(cb)), added: only(b, cb, new Map(ca)) }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [city, base = '广州'] = process.argv.slice(2)
  if (!city) { console.error('usage: node tests/library/scheme-diff.mjs <city> [base]'); process.exit(1) }
  const { removed, added } = schemeDiff(city, base)
  const sections = [...new Set([...removed, ...added].map(u => u.section))]
  console.log(`${city} 相对 ${base}：${base} 独有 ${removed.length} 处，${city} 独有 ${added.length} 处（城市名已遮盖）`)
  for (const section of sections) {
    console.log(`\n[${section || '（开头）'}]`)
    for (const u of removed.filter(u => u.section === section)) console.log(`  − ${base} ${u.address}  ${u.text.replace(/\s+/g, ' ').slice(0, 140)}`)
    for (const u of added.filter(u => u.section === section)) console.log(`  + ${city} ${u.address}  ${u.text.replace(/\s+/g, ' ').slice(0, 140)}`)
  }
}
