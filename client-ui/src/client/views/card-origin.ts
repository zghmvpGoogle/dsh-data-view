/**
 * What a conversation card says about where its numbers came from (docs/foundation-plan.md F2.3, F2.4): the step
 * row's tags, the reply card's footer, and the 结果不完整 line. The wording comes from `parts/provenance.ts`, so a
 * card reads the same as the 考核结果 view, the 结果 tab and board widgets. React-free (ui-guidelines 7).
 */
import type { DataProvenance } from '@dsa/fixtures'
import { provenanceOfMeta, provenanceTone, provenanceView } from '../parts/provenance.ts'

export interface CardTag {
  readonly text: string
  readonly tone: 'neutral' | 'warn' | 'error'
}

/** One card's origin as shown. */
export interface CardOrigin {
  /** Badges on the row, at most two (ui-guidelines 6.6), the one asking for action first. */
  readonly tags: readonly CardTag[]
  /** 数据取于 HH:MM, or null. */
  readonly fetched: string | null
  /** The 结果不完整 line, or null when complete. */
  readonly partial: string | null
}

/** Badge of an incomplete result on a closed step row; the full line shows when the row opens. */
export const PARTIAL_TAG = '结果不完整'

/** Most badges one card carries (ui-guidelines 6.6). */
const MAX_TAGS = 2

interface StepLike {
  readonly provenance?: DataProvenance
  readonly dataSource?: string
  readonly status?: string
}

/**
 * A step row's badges and lines. Order: the status badge (needs a look), a caution about the data (样例 / 合成),
 * 结果不完整, then the plain 数仓数据 tag, which is the first dropped when there are more than two.
 * @param meta - the step meta.
 * @param labels - status badge words: `assumption` (with a data source: 假设, else 待确认), `temp` (临时口径).
 * @param now - the viewer's clock, for the fetch time.
 */
export function stepOrigin(meta: StepLike, labels: { readonly needsConfirm: string; readonly temp: string }, now: Date = new Date()): CardOrigin {
  const provenance = provenanceOfMeta(meta)
  const view = provenance ? provenanceView(provenance, now) : null
  const tags: CardTag[] = []
  if (meta.status === 'assumption') tags.push({ text: meta.dataSource !== undefined ? '假设' : labels.needsConfirm, tone: 'error' })
  if (meta.status === 'warning') tags.push({ text: labels.temp, tone: 'warn' })
  const source = view ? { text: view.tag, tone: provenanceTone(provenance) } satisfies CardTag : null
  if (source && source.tone === 'warn') tags.push(source)
  if (view?.partial) tags.push({ text: PARTIAL_TAG, tone: 'warn' })
  if (source && source.tone !== 'warn') tags.push(source)
  return { tags: tags.slice(0, MAX_TAGS), fetched: view?.fetched ?? null, partial: view?.partial ?? null }
}

/**
 * The reply card's origin: no badges (its risks row carries the 样例 / 合成 caution), the fetch time in the footer,
 * and the 结果不完整 line above the conclusion, since it asks the analyst to act (ui-guidelines 4.10 第 1 层).
 */
export function replyOrigin(meta: { readonly provenance?: DataProvenance }, now: Date = new Date()): CardOrigin {
  if (!meta.provenance) return { tags: [], fetched: null, partial: null }
  const view = provenanceView(meta.provenance, now)
  return { tags: [], fetched: view.fetched, partial: view.partial }
}
