/** Assessment table, and the card list that replaces it at <= 640px. */
import type { KeyboardEvent } from 'react'
import clsx from 'clsx'
import type { ResultRule, ResultStation } from '../../remote.ts'
import {
  asSortKey, barPercent, columnsOf, formatMoney, formatScore, heatLevel, maxTotal, nextSort, regionText,
  type ResultColumn, type SortDir, type SortKey,
} from './derive.ts'
import { GradeTag } from './widgets.tsx'
import css from './ResultsView.module.css'

/** Move focus between rows. Enter and Space open the detail; arrows, Home and End move. */
function moveRow(event: KeyboardEvent<HTMLElement>, rows: readonly ResultStation[], index: number, onOpen: (id: string) => void, rowId: (id: string) => string): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    const row = rows[index]
    if (row) onOpen(row.id)
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
  event.preventDefault()
  const last = rows.length - 1
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : event.key === 'ArrowDown' ? Math.min(last, index + 1) : Math.max(0, index - 1)
  const id = rows[next]?.id
  if (!id) return
  document.getElementById(rowId(id))?.focus()
}

function ScoreCell({ station, rule }: { station: ResultStation; rule: ResultRule }) {
  const item = station.items[rule.id]
  if (!item) return <td className={css.cell}>—</td>
  if (item.exempt) return <td className={clsx(css.cell, css.exempt)}>免考</td>
  if (item.score === null) {
    const reason = item.missing
    return (
      <td className={css.cell}>
        <span className={reason ? css.gap : css.exempt} title={reason ?? undefined} aria-label={reason ? `缺值，${reason}` : '缺值'}>—</span>
      </td>
    )
  }
  const level = heatLevel(item.score)
  return <td className={css.cell} {...(level === null ? {} : { 'data-heat': String(level) })}>{formatScore(item.score)}</td>
}

function Header({ column, sortKey, sortDir, onSort }: {
  column: ResultColumn
  sortKey: SortKey
  sortDir: SortDir
  onSort: (next: { key: SortKey; dir: SortDir }) => void
}) {
  const active = sortKey === column.key
  const ariaSort = active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'
  return (
    <th scope="col" aria-sort={ariaSort} className={clsx(!column.numeric && css.left, column.key === 'name' && css.nameCell)}>
      <button
        type="button"
        className={css.sortBtn}
        title={column.title}
        aria-label={`${column.title}${active ? (sortDir === 'asc' ? '，升序' : '，降序') : ''}`}
        onClick={() => { onSort(nextSort({ key: sortKey, dir: sortDir }, column.key)) }}
      >
        {column.label}
        {active ? <span aria-hidden>{sortDir === 'asc' ? ' ↑' : ' ↓'}</span> : null}
      </button>
    </th>
  )
}

/**
 * Render the results table and the narrow-screen cards.
 * @param props.rows - already filtered and sorted.
 * @param props.scale - every station, so the total bar keeps a stable max.
 */
export function ResultsTable({ rows, rules, scale, sortKey, sortDir, selectedId, total, onSort, onOpen }: {
  rows: readonly ResultStation[]
  rules: readonly ResultRule[]
  scale: readonly ResultStation[]
  sortKey: string
  sortDir: SortDir
  selectedId: string
  total: number
  onSort: (next: { key: SortKey; dir: SortDir }) => void
  onOpen: (id: string) => void
}) {
  const columns = columnsOf(rules)
  const weights = rules.filter(rule => rule.kind === 'weight')
  const key = asSortKey(sortKey)
  const max = maxTotal(scale)
  const stop = rows.some(row => row.id === selectedId) ? selectedId : rows[0]?.id
  return (
    <>
      <div className={css.scroll}>
        <table className={css.table}>
          <caption className={css.srOnly}>考核结果，显示 {rows.length} / {total} 个站点</caption>
          <thead>
            <tr>
              {columns.map(column => (
                <Header key={column.key} column={column} sortKey={key} sortDir={sortDir} onSort={onSort} />
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((station, index) => {
              const region = regionText(station)
              return (
                <tr
                  key={station.id}
                  id={`results-row-${station.id}`}
                  tabIndex={station.id === stop ? 0 : -1}
                  aria-selected={station.id === selectedId}
                  onClick={() => { onOpen(station.id) }}
                  onKeyDown={event => { moveRow(event, rows, index, onOpen, id => `results-row-${id}`) }}
                >
                  <th scope="row" className={css.nameCell} title={station.name}>
                    <span className={css.cell}>
                      <span className={css.stationName}>{station.name}</span>
                      <span className={css.stationId}>{station.id}</span>
                    </span>
                  </th>
                  <td title={region || undefined}><span className={css.region}>{region || '—'}</span></td>
                  <td>
                    <span className={css.totalCell}>
                      <span>{formatScore(station.total)}</span>
                      <span className={css.track} aria-hidden><span style={{ width: `${barPercent(station.total, max)}%` }} /></span>
                    </span>
                  </td>
                  <td className={css.gradeCell}><GradeTag grade={station.grade} /></td>
                  <td className={css.cell}>{station.rank ?? '—'}</td>
                  <td className={css.cell}>{formatMoney(station.bonus)}</td>
                  <td className={css.cell}>{formatMoney(station.penalty)}</td>
                  {weights.map(rule => <ScoreCell key={rule.id} station={station} rule={rule} />)}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <ul className={css.cards} aria-label="考核结果">
        {rows.map((station, index) => (
          <li key={station.id}>
            <button
              type="button"
              id={`results-card-${station.id}`}
              className={css.card}
              tabIndex={station.id === stop ? 0 : -1}
              aria-pressed={station.id === selectedId}
              onClick={() => { onOpen(station.id) }}
              onKeyDown={event => { moveRow(event, rows, index, onOpen, id => `results-card-${id}`) }}
            >
              <span className={css.cardName}>
                {station.name}
                <span className={css.stationId}>{station.id}</span>
              </span>
              <GradeTag grade={station.grade} />
              <span className={css.cardScore}>总分 {formatScore(station.total)}</span>
              <span className={css.cardBonus}>奖金 {formatMoney(station.bonus)}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
