/** Assessment table, and the card list that replaces it at <= 640px. */
import { useContext, type KeyboardEvent } from 'react'
import clsx from 'clsx'
import type { ResultRule, ResultStation } from '../../remote.ts'
import { IdText } from '../common/ui.tsx'
import {
  asSortKey, ATTENTION_SCORE, columnsOf, formatMoney, formatPenalty, formatScore, heatLevel, lineageIdOf, nextSort, regionText,
  type ResultColumn, type SortDir, type SortKey,
} from './derive.ts'
import { GradeTag } from './widgets.tsx'
import { LineageHeader } from '../../lineage/LineagePopover.tsx'
import { VersionContext } from '../data/index.ts'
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
  if (item.exempt) {
    return <td className={clsx(css.cell, css.mark)} {...(item.missing ? { title: item.missing } : {})}>免考</td>
  }
  if (item.score === null) {
    const reason = item.missing
    return (
      <td className={clsx(css.cell, css.mark)} {...(reason ? { title: reason } : {})} aria-label={reason ? `缺值，${reason}` : '缺值'}>
        缺值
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
  const versionId = useContext(VersionContext)
  const active = sortKey === column.key
  const ariaSort = active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'
  const lineage = versionId ? lineageIdOf(column.key) : null
  const sort = () => { onSort(nextSort({ key: sortKey, dir: sortDir }, column.key)) }
  if (lineage !== null) {
    // The label opens how the column is computed; the arrow beside it sorts.
    return (
      <th scope="col" aria-sort={ariaSort} className={clsx(!column.numeric && css.left, column.key === 'name' && css.nameCell)}>
        <span className={css.headSplit}>
          <LineageHeader target={{ versionId, id: lineage }} className={css.headLabel} title={`${column.title}：点击查看怎么算出来`}>{column.label}</LineageHeader>
          <button
            type="button"
            className={css.headSort}
            aria-label={`按${column.title}排序${active ? (sortDir === 'asc' ? '，当前升序' : '，当前降序') : ''}`}
            onClick={sort}
          >
            <span aria-hidden>{active ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
          </button>
        </span>
      </th>
    )
  }
  return (
    <th scope="col" aria-sort={ariaSort} className={clsx(!column.numeric && css.left, column.key === 'name' && css.nameCell)}>
      <button
        type="button"
        className={css.sortBtn}
        title={column.title}
        aria-label={`${column.title}${active ? (sortDir === 'asc' ? '，升序' : '，降序') : ''}`}
        onClick={sort}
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
 * Totals are numbers plus the grade column; a 0-based bar hides the 85–106 spread.
 */
export function ResultsTable({ rows, rules, sortKey, sortDir, selectedId, total, onSort, onOpen }: {
  rows: readonly ResultStation[]
  rules: readonly ResultRule[]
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
  const stop = rows.some(row => row.id === selectedId) ? selectedId : rows[0]?.id
  return (
    <>
      <div className={css.scroll}>
        <p className={css.heatLegend}>着色：低于 {ATTENTION_SCORE} 分</p>
        <div className={css.scrollBody}>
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
                    <th scope="row" className={css.nameCell}>
                      <span className={css.nameLine}>
                        <span className={css.stationName} title={station.name}>{station.name}</span>
                        <span className={css.nameId}><IdText value={station.id} label={station.name} /></span>
                      </span>
                    </th>
                    <td className={css.region} title={region || undefined}>{region || '—'}</td>
                    <td className={css.cell}>{formatScore(station.total)}</td>
                    <td className={css.gradeCell}><GradeTag grade={station.grade} /></td>
                    <td className={css.cell}>{station.rank ?? '—'}</td>
                    <td className={clsx(css.cell, css.money)}>{formatMoney(station.bonus)}</td>
                    <td className={clsx(css.cell, css.money)}>{formatPenalty(station.penalty)}</td>
                    {weights.map(rule => <ScoreCell key={rule.id} station={station} rule={rule} />)}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
      <ul className={css.cards} aria-label="考核结果">
        {rows.map((station, index) => (
          <li key={station.id}>
            <button
              type="button"
              id={`results-card-${station.id}`}
              className={css.card}
              title={`${station.name}（${station.id}）`}
              tabIndex={station.id === stop ? 0 : -1}
              aria-pressed={station.id === selectedId}
              onClick={() => { onOpen(station.id) }}
              onKeyDown={event => { moveRow(event, rows, index, onOpen, id => `results-card-${id}`) }}
            >
              <span className={css.cardName}>
                {station.name}
                <span className={css.cardId}>{station.id}</span>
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
