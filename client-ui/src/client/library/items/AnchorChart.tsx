/** Scoring anchors as a polyline: metric value on x, score on y. */
import type { Anchor } from '../data/index.ts'
import css from './items.module.css'

const W = 520, H = 170

/**
 * Draw the anchors of a piecewise rule.
 * @param props.anchors - anchors laid out left to right (percent coordinates).
 * @returns the chart.
 */
export function AnchorChart({ anchors }: { anchors: Anchor[] }) {
  const points = anchors.map(a => ({
    x: Math.round(30 + (a.x - 6) / 88 * 460), y: Math.round(28 + (a.y - 10) / 70 * 100), label: a.label, score: a.score,
  }))
  const summary = points.map(p => `${p.label} → ${p.score} 分`).join('，')
  return (
    <div className={css.chartScroll}>
      <svg className={css.chart} width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`计分锚点：${summary}`}>
        <line x1="20" y1="128" x2="500" y2="128" className={css.chartAxis} />
        <polyline points={points.map(p => `${p.x},${p.y}`).join(' ')} className={css.chartLine} />
        {points.map(p => (
          <g key={`${p.label}-${p.score}`}>
            <circle cx={p.x} cy={p.y} r="5" className={css.chartDot} />
            <text x={p.x} y={p.y - 12} textAnchor="middle" className={css.chartScore}>{p.score} 分</text>
            <text x={p.x} y="150" textAnchor="middle" className={css.chartLabel}>{p.label}</text>
          </g>
        ))}
      </svg>
    </div>
  )
}
