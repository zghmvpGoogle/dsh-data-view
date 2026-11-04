/**
 * The version switcher of the library page: one button naming the selected version, a popup with a search box and
 * the versions grouped by period. With ten cities (and more months to come) a row of buttons does not scale; this
 * shows state (当前 / 草稿 / 历史) and the 代确认 badge on every option and filters as you type. Archived versions
 * (the earlier months, read-only) are listed together under 历史 after the periods that are still in use. Keyboard: ↑ ↓ Home End
 * move, Enter picks, Escape closes and returns to the button, typing filters.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { Tag } from '../../parts/Tag.tsx'
import type { LibrarySummary } from '../../remote.ts'
import css from './VersionPicker.module.css'

const STATE: Record<string, { label: string; tone: 'success' | 'warning' | 'outline' }> = {
  current: { label: '当前', tone: 'success' },
  draft: { label: '草稿', tone: 'warning' },
}
const stateOf = (state: string): { label: string; tone: 'success' | 'warning' | 'outline' } => STATE[state] ?? { label: '历史', tone: 'outline' }
export const cityOf = (v: LibrarySummary): string => v.scope.values.join('、')

/** Versions whose city, label, period or state contain every word of the query. */
export function filterVersions(versions: LibrarySummary[], query: string): LibrarySummary[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return versions
  return versions.filter(v => {
    const hay = `${cityOf(v)} ${v.label} ${v.period} ${stateOf(v.state).label} ${v.provisional ? '代确认 暂定' : ''}`.toLowerCase()
    return words.every(w => hay.includes(w))
  })
}

/**
 * Render the switcher.
 * @param props.versions - every version of the index.
 * @param props.value - the selected version id.
 * @param props.onPick - called with the picked version id.
 * @param props.triggerState - write the version's state (当前 · 代确认) on the closed picker; false where the page shows
 *   its own state badge beside it (the 指标库 header), so the state is not said twice.
 * @returns the button and its popup.
 */
export function VersionPicker({ versions, value, onPick, triggerState = true }: { versions: LibrarySummary[]; value: string; onPick: (versionId: string) => void; triggerState?: boolean }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const listId = useId()
  const current = versions.find(v => v.versionId === value)
  const shown = useMemo(() => filterVersions(versions, query), [versions, query])
  const live = useMemo(() => shown.filter(v => v.state !== 'archived'), [shown])
  const archived = useMemo(() => shown.filter(v => v.state === 'archived').sort((a, b) => b.period.localeCompare(a.period) || cityOf(a).localeCompare(cityOf(b))), [shown])
  const periods = useMemo(() => [...new Set(live.map(v => v.period))].sort().reverse(), [live])
  // The options in the order they are listed, so the arrow keys follow what is on screen.
  const ordered = useMemo(() => [...periods.flatMap(period => live.filter(v => v.period === period)), ...archived], [periods, live, archived])

  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const close = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => { document.removeEventListener('mousedown', close) }
  }, [open])
  useEffect(() => { setActive(0) }, [query])
  useEffect(() => { document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: 'nearest' }) }, [active, listId])

  const choose = (versionId: string) => { onPick(versionId); setOpen(false); setQuery(''); trigger.current?.focus() }
  const onKey = (event: React.KeyboardEvent) => {
    const last = ordered.length - 1
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => Math.min(last, i + 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => Math.max(0, i - 1)) }
    else if (event.key === 'Home') { event.preventDefault(); setActive(0) }
    else if (event.key === 'End') { event.preventDefault(); setActive(Math.max(0, last)) }
    else if (event.key === 'Enter') { event.preventDefault(); const pick = ordered[active]; if (pick) choose(pick.versionId) }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); setQuery(''); trigger.current?.focus() }
    else if (event.key === 'Tab') setOpen(false)
  }

  let index = -1
  const renderOption = (v: LibrarySummary) => {
    index += 1
    const n = index
    const info = stateOf(v.state)
    return (
      <li
        key={v.versionId} id={`${listId}-${n}`} role="option" aria-selected={v.versionId === value}
        className={clsx(css.option, n === active && css.optionActive, v.versionId === value && css.optionSelected)}
        onMouseMove={() => { setActive(n) }} onClick={() => { choose(v.versionId) }}
      >
        <span className={css.optionCity}>{cityOf(v)}</span>
        {v.state === 'archived' ? <span className={css.optionMeta}>{v.period}</span> : null}
        <Tag tone={info.tone}>{info.label}</Tag>
        {v.provisional ? <Tag tone="warning">代确认</Tag> : null}
        {v.counts.openIssues > 0 ? <span className={css.optionMeta}>待决 {v.counts.openIssues}</span> : null}
      </li>
    )
  }
  return (
    <div className={css.root} ref={root}>
      <button
        ref={trigger} type="button" className={css.trigger} aria-haspopup="listbox" aria-expanded={open} aria-label={`选择方案，当前 ${current ? `${cityOf(current)} ${current.period}` : '未选择'}`}
        onClick={() => { setOpen(o => !o) }}
        onKeyDown={event => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true) } }}
      >
        <span className={css.triggerCity}>{current ? cityOf(current) : '选择方案'}</span>
        {current ? <span className={css.triggerMeta}>{triggerState ? `${current.period} · ${stateOf(current.state).label}${current.provisional ? ' · 代确认' : ''}` : current.period}</span> : null}
        <span className={css.caret} aria-hidden>▾</span>
      </button>
      {open ? (
        <div className={css.popup} onKeyDown={onKey}>
          <input
            ref={search} className={css.search} type="text" role="combobox" aria-expanded aria-controls={listId} aria-activedescendant={ordered[active] ? `${listId}-${active}` : undefined}
            aria-label="搜索方案" placeholder={`搜索城市或月份（共 ${versions.length} 个方案）`} value={query} onChange={event => { setQuery(event.target.value) }}
          />
          <ul id={listId} className={css.list} role="listbox" aria-label="方案列表">
            {periods.map(period => (
              <li key={period} role="presentation">
                <div className={css.group} role="presentation">{period} · {live.filter(v => v.period === period).length} 个</div>
                <ul className={css.options} role="group" aria-label={period}>
                  {live.filter(v => v.period === period).map(renderOption)}
                </ul>
              </li>
            ))}
            {archived.length ? (
              <li role="presentation">
                <div className={css.group} role="presentation">历史 · {archived.length} 个（归档，只读）</div>
                <ul className={css.options} role="group" aria-label="历史">
                  {archived.map(renderOption)}
                </ul>
              </li>
            ) : null}
            {ordered.length === 0 ? <li className={css.empty} role="presentation">没有匹配“{query.trim()}”的方案。</li> : null}
          </ul>
          <div className={css.live} role="status" aria-live="polite">{ordered.length} 个方案</div>
        </div>
      ) : null}
    </div>
  )
}
