// Bare numbers in a reply's conclusion that render can ground itself, so the number check does not bounce the reply
// for them: a score line (低于 60 分, 60–80 分) that is a band line of score_compute or a grade line of the cited
// scheme, and a station count (60 个站点) that equals the stations of a cited run or a count in this session's
// queries. Each is turned into a placeholder with its number and tag; any other bare number is left for the check.
import type { NumberTag } from '@dsa/fixtures'

/** What a bare number may be grounded on. */
export interface ProseGround {
  /** Score lines: band lines and the scheme's grade lines. */
  lines: ReadonlySet<number>
  /** Station counts and the tag a matching count gets (computed for a run, temporary for a query). */
  counts: ReadonlyMap<number, NumberTag>
}

/** A number written into the conclusion as {placeholder}. */
export interface GroundedNumber { v: number; text: string; tag: NumberTag }

const LINE_BEFORE = '(?:低于|高于|不足|不到|未达|超过|达到|达|满|到|至|≥|≤|<|>|>=|<=)'
const RANGE = /(\d+(?:\.\d+)?)\s*([–—\-~～至到])\s*(\d+(?:\.\d+)?)(\s*分)/g
const LINE = new RegExp(`(${LINE_BEFORE}\\s*)(\\d+(?:\\.\\d+)?)(\\s*分)`, 'g')
const COUNT = /(\d+)(\s*个\s*(?:考核|在册|在营|参评|计分|名单内)?\s*(?:站点|站))/g

/**
 * @returns the text with the grounded numbers as placeholders, and the numbers to add. Keys already in `taken`
 *   are not reused for a different number.
 */
export function groundProse(text: string, ground: ProseGround, taken: ReadonlySet<string>): { text: string; numbers: Record<string, GroundedNumber> } {
  const numbers: Record<string, GroundedNumber> = {}
  const keyFor = (prefix: string, v: number, tag: NumberTag): string => {
    let key = `${prefix}${v}`
    for (let i = 2; taken.has(key) || (numbers[key] && numbers[key]!.v !== v); i++) key = `${prefix}${v}_${i}`
    numbers[key] = { v, text: String(v), tag }
    return `{${key}}`
  }
  const isLine = (raw: string) => ground.lines.has(Number(raw))
  const plain = (part: string): string => part
    .replace(RANGE, (whole, a: string, dash: string, b: string, unit: string) => (isLine(a) && isLine(b) ? `${keyFor('分数线', Number(a), 'quoted')}${dash}${keyFor('分数线', Number(b), 'quoted')}${unit}` : whole))
    .replace(LINE, (whole, before: string, n: string, after: string) => (isLine(n) ? `${before}${keyFor('分数线', Number(n), 'quoted')}${after}` : whole))
    .replace(COUNT, (whole, n: string, after: string) => {
      const tag = ground.counts.get(Number(n))
      return tag ? `${keyFor('站数', Number(n), tag)}${after}` : whole
    })
  // the model's own placeholders are left as they are
  const out = text.split(/(\{[^}]*\})/).map(part => (part.startsWith('{') && part.endsWith('}') ? part : plain(part))).join('')
  return { text: out, numbers }
}
