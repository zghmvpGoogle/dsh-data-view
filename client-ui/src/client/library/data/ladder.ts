/** The review ladder shown on the page (docs/prototype): 已抽取 → 已核对原文 → 已验证 → 已发布. */
import type { ReviewStep } from '../../remote.ts'

export const LADDER: { step: ReviewStep; glyph: string; label: string }[] = [
  { step: 'extracted', glyph: '○', label: '已抽取' },
  { step: 'source-checked', glyph: '◐', label: '已核对原文' },
  { step: 'verified', glyph: '●', label: '已验证' },
  { step: 'published', glyph: '★', label: '已发布' },
]

/** The checklist an analyst ticks before an object counts as checked against the scheme text. */
export const CHECKLIST: { key: string; label: string }[] = [
  { key: 'direction', label: '方向与原文一致' },
  { key: 'anchors', label: '锚点与原文表格一致' },
  { key: 'unit', label: '单位与量纲一致' },
  { key: 'scope', label: '适用范围、时间口径与原文一致' },
]

export const rankOf = (step: ReviewStep | undefined): number => LADDER.findIndex(l => l.step === (step ?? 'extracted'))

/** Glyph and label of a step. */
export const stepInfo = (step: ReviewStep | undefined): { step: ReviewStep; glyph: string; label: string } => LADDER[Math.max(0, rankOf(step))]!
