/**
 * Where numbers came from, said one way on every surface (docs/foundation-plan.md F1.2, F2.3, F2.4): the 考核结果
 * view, the 结果 tab, board widgets, reconciliation, the overview and the conversation cards all go through
 * `provenanceView`. Cards written before `DataProvenance` existed are read by `provenanceFrom`, the only place that
 * still guesses from label text.
 */
import type { DataProvenance } from '@dsa/fixtures'

/** Banner kind: sample outranks synthetic; a real warehouse draws no caution banner. */
export type ProvenanceKind = DataProvenance['kind']

/** What a surface shows for one provenance. */
export interface ProvenanceView {
  readonly kind: ProvenanceKind
  /** Short tag: 样例数据 / 合成数据 / 数仓数据 / 自定义数据. */
  readonly tag: string
  /** One-line caution (empty for a real warehouse, which needs none). */
  readonly note: string
  /** The source's name as written in a banner, e.g. 主数据库, or 合成数仓（不是真实经营数据）. */
  readonly phrase: string
  /** 数据取于 HH:MM (another day: MM-DD HH:MM), or null when the numbers were not fetched. */
  readonly fetched: string | null
  /** 结果不完整 line, or null when complete. */
  readonly partial: string | null
  /** 结算批次（已发布）or 试算. */
  readonly baseline: string
}

const TAG: Record<ProvenanceKind, string> = { sample: '样例数据', synthetic: '合成数据', warehouse: '数仓数据', custom: '自定义数据' }
const NOTE: Record<ProvenanceKind, string> = {
  sample: '样例数据不是真实经营数据，数字只能当作假设',
  synthetic: '合成数仓数据不是真实经营数据，只用于测试和演示',
  warehouse: '',
  custom: '自定义输入的数据，数字只能当作假设',
}

const pad = (n: number): string => String(n).padStart(2, '0')

/**
 * 数据取于 HH:MM, to the minute (ui-guidelines 5). A fetch on another day than `now` adds the date.
 * @param iso - fetch time.
 * @param now - the viewer's clock.
 * @returns the line, or null for a missing or unreadable time.
 */
export function fetchedText(iso: string | null | undefined, now: Date = new Date()): string | null {
  if (!iso) return null
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return null
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate()
  return sameDay ? `数据取于 ${time}` : `数据取于 ${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${time}`
}

/**
 * The incomplete-result line (F2.3), the same on every surface.
 * @returns the line, or null when nothing is missing.
 */
export function partialText(partial: DataProvenance['partial'] | null | undefined): string | null {
  if (!partial || (partial.unmapped === 0 && partial.items === 0)) return null
  const parts: string[] = []
  if (partial.unmapped > 0) parts.push(`还有 ${partial.unmapped} 个度量没有映射`)
  if (partial.items > 0) parts.push(`${partial.items} 个考核项算不出`)
  return `${parts.join('，')}，结果不完整`
}

/**
 * The one reading of a provenance.
 * @param p - the provenance.
 * @param now - the viewer's clock, for the fetch time.
 */
export function provenanceView(p: DataProvenance, now: Date = new Date()): ProvenanceView {
  const name = p.label.trim()
  const phrase = p.kind === 'sample' ? '样例数据（构造值，只用于演示）'
    : p.kind === 'synthetic' ? `${name || '合成数仓'}${name.includes('不是真实经营数据') ? '' : '（不是真实经营数据）'}`
    : p.kind === 'custom' ? (name || '自定义数据')
    : (name || '数据源')
  return {
    kind: p.kind,
    tag: TAG[p.kind],
    note: NOTE[p.kind],
    phrase,
    fetched: p.kind === 'warehouse' || p.kind === 'synthetic' ? fetchedText(p.fetchedAt, now) : null,
    partial: partialText(p.partial),
    baseline: p.baseline === 'settlement' ? '结算批次（已发布）' : '试算',
  }
}

/** Older shapes that still name a source: a run (`source` + `label` + `synthetic`) or a card's `dataSource` text. */
export interface LegacySource {
  readonly source?: string | null
  readonly label?: string | null
  readonly synthetic?: boolean | null
  readonly fetchedAt?: string | null
  readonly partial?: DataProvenance['partial'] | null
  readonly settlement?: boolean
}

/**
 * A provenance for something that carries none: a run view (source, label, synthetic flag) or the text of an older card.
 * Text is read only here: 样例 → sample, 合成 → synthetic.
 */
export function provenanceFrom(legacy: LegacySource): DataProvenance {
  const label = (legacy.label ?? '').trim()
  const head = label.split(' · ')[0]?.trim() ?? ''
  const source = legacy.source ?? (/样例/.test(label) ? 'sample' : label ? 'warehouse' : 'custom')
  const kind: ProvenanceKind = source === 'sample' ? 'sample'
    : source === 'custom' ? 'custom'
    : legacy.synthetic === true || (legacy.synthetic == null && /合成/.test(label)) ? 'synthetic'
    : 'warehouse'
  return {
    kind,
    label: kind === 'sample' ? '样例数据' : head,
    ...(legacy.fetchedAt ? { fetchedAt: legacy.fetchedAt } : {}),
    ...(legacy.partial ? { partial: legacy.partial } : {}),
    baseline: legacy.settlement ? 'settlement' : 'trial',
  }
}

/** A card meta's provenance: its own, else read from its older `dataSource` text; null when it names no source. */
export function provenanceOfMeta(meta: { readonly provenance?: DataProvenance; readonly dataSource?: string } | null | undefined): DataProvenance | null {
  if (!meta) return null
  if (meta.provenance) return meta.provenance
  return meta.dataSource ? provenanceFrom({ label: meta.dataSource }) : null
}

/**
 * One banner for a set of sources (a board's widgets): sample outranks synthetic outranks custom; a real warehouse
 * needs none. The earliest fetch and the largest incompleteness are kept so the page never looks fresher or fuller.
 */
export function mergeProvenance(list: readonly DataProvenance[]): DataProvenance | null {
  if (!list.length) return null
  const order: ProvenanceKind[] = ['sample', 'synthetic', 'custom', 'warehouse']
  const worst = [...list].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0]!
  const fetched = list.map(p => p.fetchedAt).filter((x): x is string => Boolean(x)).sort()[0]
  const partial = list.map(p => p.partial).filter(Boolean).sort((a, b) => (b!.unmapped + b!.items) - (a!.unmapped + a!.items))[0]
  return { ...worst, ...(fetched ? { fetchedAt: fetched } : {}), ...(partial ? { partial } : {}) }
}

/** The data-source status (dsaLibrary.dataSource) as a provenance: sample, synthetic warehouse, or a real one. */
export function provenanceOfStatus(status: { readonly kind: 'sample' | 'warehouse'; readonly label: string; readonly synthetic: boolean }): DataProvenance {
  const kind: ProvenanceKind = status.kind === 'sample' ? 'sample' : status.synthetic ? 'synthetic' : 'warehouse'
  return { kind, label: kind === 'sample' ? '样例数据' : status.label.trim(), baseline: 'trial' }
}

/** A run view (results, trace, comparison) as a provenance. */
export function provenanceOfRun(run: {
  readonly source: string
  readonly label: string
  readonly synthetic?: boolean | null
  readonly fetchedAt?: string | null
  readonly partial?: DataProvenance['partial'] | null
  readonly settlement?: { readonly state: string } | null
}): DataProvenance {
  return provenanceFrom({
    source: run.source, label: run.label, synthetic: run.synthetic ?? null, fetchedAt: run.fetchedAt ?? null,
    partial: run.partial ?? null, settlement: run.settlement?.state === 'published',
  })
}

/** Short caution for a station panel or a result block: 样例数据，不是真实结果. Null for a real warehouse. */
export function unrealText(p: DataProvenance | null | undefined): string | null {
  if (!p || p.kind === 'warehouse') return null
  return `${TAG[p.kind]}，不是真实结果`
}

/** Badge tone of a provenance: a real warehouse is neutral, anything else a caution. */
export function provenanceTone(p: DataProvenance | null | undefined): 'warn' | 'neutral' {
  return !p || p.kind === 'warehouse' ? 'neutral' : 'warn'
}
