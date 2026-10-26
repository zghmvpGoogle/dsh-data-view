/**
 * 用到的指标: the item's metric formula and scoring formula, each reference opening
 * the lineage popover, then the inputs with a mapping line on measures.
 * Default open. Missing lineage falls back to the display formula.
 */
import { useContext, useState } from 'react'
import { LineageHeader, useLineage } from '../../lineage/LineagePopover.tsx'
import { VersionContext, useModel } from '../data/index.ts'
import { readablePlain } from '../review/humanize.ts'
import type { ItemModel } from '../data/index.ts'
import {
  FORMULA_UNAVAILABLE, METRIC_FORMULA_LABEL, SCORING_FORMULA_LABEL, USED_LABEL,
  itemFormulaModel, rowMapping, type FormulaPiece, type UsedInput,
} from './formula.ts'
import css from './items.module.css'

function FormulaTokens({ label, pieces, versionId }: { label: string; pieces: readonly FormulaPiece[]; versionId: string }) {
  if (pieces.length === 0) return null
  return (
    <div className={css.formulaBlock}>
      <div className={css.formulaLabel} aria-hidden="true">{label}</div>
      <div className={css.formulaLine} role="group" aria-label={label}>
        {pieces.map((piece, index) => (
          piece.ref
            ? (
              <LineageHeader
                key={`${piece.ref}:${index}`}
                target={{ versionId, id: piece.ref }}
                title={`查看「${piece.text}」怎么来的`}
                className={css.formulaRef}
              >
                {piece.text}
              </LineageHeader>
            )
            : <span key={index}>{piece.text}</span>
        ))}
      </div>
    </div>
  )
}

function UsedRow({ versionId, input }: { versionId: string; input: UsedInput }) {
  const node = useLineage(versionId, input.id)
  const summary = node.data ? rowMapping(input.kind, node.data.source ?? null) : null
  return (
    <li className={css.usedRow}>
      <LineageHeader target={{ versionId, id: input.id }} title={`查看「${input.name}」怎么来的`}>{input.name}</LineageHeader>
      <span className={css.usedKind}>{input.kindLabel}</span>
      {node.data?.unit ? <span className={css.usedUnit}>{node.data.unit}</span> : null}
      {summary ? <span className={css.usedMap} data-status={summary.status}>{summary.text}</span> : null}
    </li>
  )
}

/**
 * The formula block at the top of an item.
 * @param props.item - the selected item.
 * @returns the disclosure, open by default.
 */
export function ItemFormula({ item }: { item: ItemModel }) {
  const versionId = useContext(VersionContext)
  const model = useModel()
  const metricId = item.metricId || null
  const metric = useLineage(versionId, metricId)
  const scoring = useLineage(versionId, item.id)
  const [open, setOpen] = useState(true)
  const display = readablePlain(item.formulaDisplay || item.formulaAst, model.nameOf)
  const astText = readablePlain(item.formulaAst, model.nameOf)
  const showAst = item.formulaAst !== '' && item.formulaAst !== item.formulaDisplay
  const settled = itemFormulaModel({
    metricId,
    metric: metric.data,
    metricError: Boolean(metric.error),
    scoring: scoring.data,
    scoringError: Boolean(scoring.error),
    formulaDisplay: display,
  })
  const waiting = (metricId !== null && metric.loading && !metric.data) || (scoring.loading && !scoring.data)
  const showPreview = waiting && settled.metricPieces.length === 0 && settled.scoringPieces.length === 0
  return (
    <details className={css.used} open={open} onToggle={event => { setOpen(event.currentTarget.open) }}>
      <summary className={css.usedSummary}>{USED_LABEL}</summary>
      <div className={css.usedBody}>
        {settled.note ? <p className={css.hint} role="status">{FORMULA_UNAVAILABLE}</p> : null}
        {settled.metricPieces.length > 0 ? (
          <FormulaTokens label={METRIC_FORMULA_LABEL} pieces={settled.metricPieces} versionId={versionId} />
        ) : showPreview ? (
          <p className={css.formulaLine}>{display || '正在读取公式…'}</p>
        ) : settled.fallbackText || settled.unavailable ? (
          <p className={css.formulaLine}>{settled.fallbackText || '还没有公式'}</p>
        ) : null}
        <FormulaTokens label={SCORING_FORMULA_LABEL} pieces={settled.scoringPieces} versionId={versionId} />
        {settled.inputs.length > 0 ? (
          <ul className={css.usedList} aria-label="用到的指标清单">
            {settled.inputs.map(input => <UsedRow key={input.id} versionId={versionId} input={input} />)}
          </ul>
        ) : null}
        {item.formulaMissing.length > 0 ? (
          <span className={css.warn}>注意：展示的公式里找不到“{item.formulaMissing.join('”“')}”，和实际计算不一致。</span>
        ) : null}
        {showAst && settled.metricPieces.length === 0 ? <span className={css.hint}>计算时按：{astText}</span> : null}
      </div>
    </details>
  )
}
