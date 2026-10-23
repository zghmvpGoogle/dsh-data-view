/** Scoring anchors: a curve, readable tick labels, and one sentence under the curve. */
import type { Anchor } from '../data/index.ts'
import { anchorTick, scoringSentence } from './labels.ts'
import css from './items.module.css'

const W = 520
const H = 140

/**
 * Draw the anchors of a piecewise rule.
 * Text is HTML at `--dsa-font-label` or larger so it does not shrink with the curve.
 * @param props.anchors - anchors laid out left to right.
 * @param props.direction - already Chinese, e.g. 越低越好.
 * @returns the chart.
 */
export function AnchorChart({ anchors, direction }: { anchors: Anchor[]; direction: string }) {
  const points = anchors.map(anchor => ({
    x: Math.round(30 + (anchor.x - 6) / 88 * 460),
    y: Math.round(28 + (anchor.y - 10) / 70 * 100),
  }))
  const sentence = scoringSentence(direction, anchors)
  return (
    <figure className={css.chartFigure}>
      <div className={css.chartBox}>
        <span className={css.axisCaption}>得分</span>
        <svg className={css.chart} viewBox={`0 0 ${W} ${H}`} role="presentation" aria-hidden="true">
          <line x1="20" y1="128" x2="500" y2="128" className={css.chartAxis} />
          <polyline points={points.map(point => `${point.x},${point.y}`).join(' ')} className={css.chartLine} />
          {points.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r="5" className={css.chartDot} />)}
        </svg>
      </div>
      <figcaption>
        <p className={css.axisCaption}>指标值</p>
        <ol className={css.ticks} aria-hidden="true">
          {anchors.map((anchor, index) => <li key={`${index}-${anchor.label}`} className={css.tick}>{anchorTick(anchor.label, anchor.score)}</li>)}
        </ol>
        {sentence ? <p className={css.sentence}>{sentence}</p> : null}
      </figcaption>
    </figure>
  )
}
