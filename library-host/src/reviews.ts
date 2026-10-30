// Review ladder of library objects: 已抽取 → 已核对原文 → 已验证 → 已发布, with the per-object checklist and the
// evidence behind each step. Kept in data/library/reviews/<period>/<city>.json, never in library.json: libraries
// change only through decisions. Free of dsh dependencies; the caller says who is acting.
import { existsSync, readFileSync } from 'node:fs'
import type { LibraryStore } from './store.ts'
import type { ObjectReview, ReviewEntry, ReviewFile, ReviewInput, ReviewStep } from './types.ts'

/** The ladder, lowest first. */
export const REVIEW_STEPS: readonly ReviewStep[] = ['extracted', 'source-checked', 'verified', 'published']

/** The checklist an analyst ticks before an object counts as checked against the scheme text. */
export const REVIEW_CHECKLIST = [
  { key: 'direction', label: '方向与原文一致' },
  { key: 'anchors', label: '锚点与原文表格一致' },
  { key: 'unit', label: '单位与量纲一致' },
  { key: 'scope', label: '适用范围、时间口径与原文一致' },
] as const

const STEP_LABEL: Record<ReviewStep, string> = { extracted: '已抽取', 'source-checked': '已核对原文', verified: '已验证', published: '已发布' }
const rank = (step: ReviewStep): number => REVIEW_STEPS.indexOf(step)
const emptyChecklist = (): Record<string, boolean> => Object.fromEntries(REVIEW_CHECKLIST.map(c => [c.key, false]))
const clean = (list: unknown): string[] => (Array.isArray(list) ? list : []).filter((e): e is string => typeof e === 'string').map(e => e.trim()).filter(Boolean)

export interface ReviewOptions {
  /** Clock for the `at` stamp; omitted is the system clock. */
  now?: () => Date
}

export class ReviewStore {
  private readonly clock: () => Date
  readonly store: LibraryStore

  constructor(store: LibraryStore, options: ReviewOptions = {}) {
    this.store = store
    this.clock = options.now ?? (() => new Date())
  }

  /** `reviews/<period>/<city>.json` in the state directory, named after the library's directory. */
  private rel(versionId: string): string | null {
    const entry = this.store.entry(versionId)
    return entry ? `reviews/${entry.dir}.json` : null
  }

  private file(versionId: string): string | null {
    const rel = this.rel(versionId)
    return rel ? this.store.statePath(rel) : null
  }

  /** The review file of a version; an empty one when nobody has reviewed anything. Unknown versions give null. */
  read(versionId: string): ReviewFile | null {
    const file = this.file(versionId)
    if (!file) return null
    const empty: ReviewFile = { format: 'dsa-library-review/1', versionId, objects: {} }
    if (!existsSync(file)) return empty
    try { return { ...empty, ...(JSON.parse(readFileSync(file, 'utf8')) as ReviewFile) } } catch { return empty }
  }

  /**
   * Record one review action.
   * @param who - the principal acting (`owner` for the local user).
   * @returns the object's new review state.
   * @throws when the version or object is unknown, or the action is not allowed (skipping a step, missing ticks or
   *   evidence, publishing with an open issue, stepping back without a reason).
   */
  record(versionId: string, objectId: string, input: ReviewInput, who: string): ObjectReview {
    if (this.store.entry(versionId)?.state === 'archived') throw new Error('归档版本只读，不能记录核对')
    const file = this.file(versionId)
    const view = this.store.object(versionId, objectId)
    if (!file || !view) throw new Error(`没有对象 ${objectId}（${versionId}）`)
    const review = this.read(versionId)!
    const current: ObjectReview = review.objects[objectId] ?? { step: 'extracted', checklist: emptyChecklist(), history: [] }

    const checklist = { ...emptyChecklist(), ...current.checklist }
    for (const [key, value] of Object.entries(input.checklist ?? {})) {
      if (!(key in checklist)) throw new Error(`核对清单里没有“${key}”`)
      checklist[key] = value === true
    }
    const step = input.step ?? current.step
    if (!REVIEW_STEPS.includes(step)) throw new Error(`未知的状态 ${String(step)}`)
    const evidence = clean(input.evidence)
    const note = (input.note ?? '').trim()

    if (rank(step) > rank(current.step)) {
      if (rank(step) > rank(current.step) + 1) throw new Error(`要逐级推进：现在是“${STEP_LABEL[current.step]}”，下一步是“${STEP_LABEL[REVIEW_STEPS[rank(current.step) + 1]!]}”`)
      if (!evidence.length) throw new Error(`标记为“${STEP_LABEL[step]}”需要附上证据：看过的原文、跑过的用例或链接`)
      if (step === 'source-checked') {
        const open = REVIEW_CHECKLIST.filter(c => !checklist[c.key]).map(c => c.label)
        if (open.length) throw new Error(`核对清单还有未勾选项：${open.join('、')}`)
      }
      if (step === 'published') {
        const issues = view.issues.filter(i => i.status !== 'resolved').map(i => `#${i.id}`)
        if (issues.length) throw new Error(`还有未解决的疑点 ${issues.join('、')}，不能发布`)
      }
    } else if (rank(step) < rank(current.step) && !note) {
      throw new Error(`退回到“${STEP_LABEL[step]}”需要写明原因（note）`)
    }

    const entry: ReviewEntry = {
      step, checklist: { ...checklist }, evidence, note, by: who, ...(input.sessionId ? { sessionId: input.sessionId } : {}), at: this.clock().toISOString(),
    }
    const next: ObjectReview = { step, checklist, history: [...current.history, entry] }
    review.objects[objectId] = next
    this.store.writeState(this.rel(versionId)!, `${JSON.stringify(review, null, 2)}\n`)
    this.store.audit.record(who, 'review.record', `object:${versionId}:${objectId}`, { step, ...(note ? { note } : {}), ...(input.sessionId ? { sessionId: input.sessionId } : {}) })
    return next
  }
}
