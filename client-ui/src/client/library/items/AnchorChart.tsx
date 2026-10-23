/** Scoring curve: score beside each anchor, metric value on the x-axis, one sentence below. */
import type { Anchor } from '../data/index.ts'
import { scoringSentence } from './labels.ts'
import css from './items.module.css'

/**
 * anchor.x is 6..94. Inset so a side label stays inside a ~320px chart.
 * @param anchorX - percent-like x from the layout.
 * @returns percent across the plot.
 */
function plotX(anchorX: number): number {
  const t = Math.min(1, Math.max(0, (anchorX - 6) / 88))
  return 22 + t * 56
}

/**
 * anchor.y is 10 (high score) .. 80 (low score).
 * Leaves room above for a score label and below for the x-axis.
 * @param anchorY - percent-like y from the layout.
 * @returns percent down the plot.
 */
function plotY(anchorY: number): number {
  const t = Math.min(1, Math.max(0, (anchorY - 10) / 70))
  return 22 + t * 40
}

function placeOf(index: number, count: number): 'start' | 'mid' | 'end' {
  if (count <= 1) return 'mid'
  if (index === 0) return 'start'
  if (index === count - 1) return 'end'
  return 'mid'
}

/**
 * Draw the anchors of a piecewise rule.
 * Labels are HTML at `--dsa-font-label` so they do not shrink with the curve.
 * @param props.anchors - anchors laid out left to right.
 * @param props.direction - already Chinese, e.g. 越低越好.
 * @returns the chart, or null when there are no anchors.
 */
export function AnchorChart({ anchors, direction }: { anchors: Anchor[]; direction: string }) {
  if (anchors.length === 0) return null
  const sentence = scoringSentence(direction, anchors)
  const laid = anchors.map((anchor, index) => ({
    anchor,
    x: plotX(anchor.x),
    y: plotY(anchor.y),
    place: placeOf(index, anchors.length),
  }))
  return (
    <figure className={css.chartFigure}>
      <div className={css.chartPlot} aria-hidden="true">
        <svg className={css.chart} viewBox="0 0 100 100" preserveAspectRatio="none" role="presentation" aria-hidden="true">
          <polyline points={laid.map(point => `${point.x},${point.y}`).join(' ')} className={css.chartLine} vectorEffect="non-scaling-stroke" />
        </svg>
        <span className={css.chartBaseline} aria-hidden="true" />
        {laid.map((point, index) => (
          <span key={`dot-${index}`} className={css.chartDot} style={{ left: `${point.x}%`, top: `${point.y}%` }} aria-hidden="true" />
        ))}
        {laid.map((point, index) => (
          <span key={`score-${index}`} className={css.scoreMark} data-place={point.place} style={{ left: `${point.x}%`, top: `${point.y}%` }}>
            {point.anchor.score} 分
          </span>
        ))}
        {laid.map((point, index) => (
          <span key={`axis-${index}`} className={css.xMark} style={{ left: `${point.x}%` }} title={point.anchor.label}>
            {point.anchor.label}
          </span>
        ))}
      </div>
      {sentence ? <p className={css.sentence}>{sentence}</p> : null}
    </figure>
  )
}
