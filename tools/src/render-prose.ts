// Bare numbers in a reply's conclusion that render can ground itself, so the number check does not bounce the reply
// for them: a score line (低于 60 分, 60–80 分) that is a band line of score_compute or a grade line of the cited
// scheme, a weight (权重 10) that a scoring rule of the cited scheme has, and a station count (60 个站点) that equals
// the stations of a cited run or a count in this session's queries. Each is turned into a placeholder with its number
// and tag. A library name with digits in it (2.1km以内单均配送时长) is not data: it is listed for the number check.
// Any other bare number is left for the check.
import type { NumberTag } from '@dsa/fixtures'

/** What a bare number may be grounded on. */
export interface ProseGround {
  /** Score lines: band lines and the scheme's grade lines. */
  lines: ReadonlySet<number>
  /** Station counts and the tag a matching count gets (computed for a run, temporary for a query). */
  counts: ReadonlyMap<number, NumberTag>
  /** Scoring rule weights of the cited schemes. */
  weights: ReadonlySet<number>
  /** Each scoring item's weight, by item name: a weight written after an item must be that item's. */
  itemWeights?: ReadonlyMap<string, number>
  /** Names of the cited schemes' objects that have digits in them. */
  names: readonly string[]
}

/** A number written into the conclusion as {placeholder}. */
export interface GroundedNumber { v: number; text: string; tag: NumberTag }

const LINE_BEFORE = '(?:低于|高于|不足|不到|未达|超过|达到|达|满|到|至|≥|≤|<|>|>=|<=)'
const RANGE = /(\d+(?:\.\d+)?)\s*([–—\-~～至到])\s*(\d+(?:\.\d+)?)(\s*分)/g
const LINE = new RegExp(`(${LINE_BEFORE}\\s*)(\\d+(?:\\.\\d+)?)(\\s*分)`, 'g')
const COUNT = /(\d+)(\s*个\s*(?:考核|在册|在营|参评|计分|名单内)?\s*(?:站点|站))/g
/** Before a count in its clause: the count is a part of the stations (其中 20 个站点), not all of them. */
const SUBSET_BEFORE = /其中|里有|中有|另有|只有|仅有|仅|(?<!共|共计)有\s*$/u
/** After a count in its clause: a condition on those stations (20 个站点低于 80 分、极差). */
const CONDITION_AFTER = new RegExp(`${LINE_BEFORE}|\\d|分|优秀|良好|合格|极差|失分|丢分|扣|评为|被评|垫底`, 'u')
/** Clause boundaries: a count and its condition are read inside one. */
const CLAUSE_END = /[，,。；;！!？?\n]/u
const WEIGHT = /(权重\s*(?:是|为)?\s*)(\d+(?:\.\d+)?)/g
/** Stands for a name while the numbers are matched: letters only, no digits. */
const MARK = /\u0001([a-z]+)\u0001/g

/** A name as written in prose, spaces allowed between its characters (超时 8 至 30 分钟). */
function nameRegex(name: string): RegExp {
  return new RegExp([...name].map(ch => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'g')
}

const markOf = (i: number): string => `\u0001${[...i.toString(26)].map(d => String.fromCharCode(97 + parseInt(d, 26))).join('')}\u0001`
const indexOf = (letters: string): number => parseInt([...letters].map(c => (c.charCodeAt(0) - 97).toString(26)).join(''), 26)

/**
 * @returns the text with the grounded numbers as placeholders, the numbers to add, and the library names found in
 *   it (as written). Keys already in `taken` are not reused for a different number.
 */
export function groundProse(text: string, ground: ProseGround, taken: ReadonlySet<string>): { text: string; numbers: Record<string, GroundedNumber>; names: string[] } {
  const numbers: Record<string, GroundedNumber> = {}
  const found: string[] = []
  const keyFor = (prefix: string, v: number, tag: NumberTag): string => {
    let key = `${prefix}${v}`
    for (let i = 2; taken.has(key) || (numbers[key] && numbers[key]!.v !== v); i++) key = `${prefix}${v}_${i}`
    numbers[key] = { v, text: String(v), tag }
    return `{${key}}`
  }
  const isLine = (raw: string) => ground.lines.has(Number(raw))
  const plain = (part: string): string => {
    // names first: their digits are not lines, weights or counts
    let rest = part
    for (const name of [...ground.names].sort((a, b) => b.length - a.length)) {
      rest = rest.replace(nameRegex(name), hit => { found.push(hit); return markOf(found.length - 1) })
    }
    return rest
      .replace(RANGE, (whole, a: string, dash: string, b: string, unit: string) => (isLine(a) && isLine(b) ? `${keyFor('分数线', Number(a), 'quoted')}${dash}${keyFor('分数线', Number(b), 'quoted')}${unit}` : whole))
      .replace(LINE, (whole, before: string, n: string, after: string) => (isLine(n) ? `${before}${keyFor('分数线', Number(n), 'quoted')}${after}` : whole))
      .replace(COUNT, (whole, n: string, after: string, at: number, all: string) => {
        const tag = ground.counts.get(Number(n))
        if (!tag) return whole
        // the station count only when the clause says nothing more about those stations
        const before = all.slice(0, at).split(CLAUSE_END).pop() ?? ''
        const rest = all.slice(at + whole.length).split(CLAUSE_END)[0] ?? ''
        if (SUBSET_BEFORE.test(before) || CONDITION_AFTER.test(rest.replace(MARK, ''))) return whole
        return `${keyFor('站数', Number(n), tag)}${after}`
      })
      .replace(WEIGHT, (whole, before: string, n: string, at: number, all: string) => {
        if (!ground.weights.has(Number(n))) return whole
        // an item named just before (配送准时率权重 10) must have that weight
        const clause = (all.slice(0, at).split(CLAUSE_END).pop() ?? '').replace(MARK, (_, letters: string) => found[indexOf(letters)] as string)
        const named = [...(ground.itemWeights ?? new Map<string, number>())].filter(([item]) => clause.includes(item)).sort((a, b) => b[0].length - a[0].length)[0]
        if (named && named[1] !== Number(n)) return whole
        return `${before}${keyFor('权重', Number(n), 'quoted')}`
      })
      .replace(MARK, (_, letters: string) => found[indexOf(letters)] as string)
  }
  // the model's own placeholders are left as they are
  const out = text.split(/(\{[^}]*\})/).map(part => (part.startsWith('{') && part.endsWith('}') ? part : plain(part))).join('')
  return { text: out, numbers, names: [...new Set(found)] }
}
