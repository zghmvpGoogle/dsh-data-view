/**
 * Shared readable pieces (docs/ui-guidelines.md §4). Views compose these;
 * they do not own layout of a whole page.
 */
import { Children, Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { IconChevronDownOutlineRegular, IconInfoOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { decisionText } from '../../parts/terms.ts'
import css from './ui.module.css'

/** Status colour. The card uses a left bar; the badge uses a tint. Text stays readable without the colour. */
export type StatusTone = 'ok' | 'warn' | 'error' | 'neutral'

/** Where a view's numbers came from. `warehouse` draws no banner. */
export type DataSourceKind = 'sample' | 'synthetic' | 'warehouse' | 'custom'

const COPY_MS = 1500

/**
 * One conclusion: a label, a large number, and an optional one-line note.
 * Status is the 3px left bar, not the number colour. A click handler makes it a button.
 * @param props.label - field name (`--dsa-font-label`).
 * @param props.value - the conclusion number.
 * @param props.note - one line of explanation, ideally ≤ 20 characters and free of jargon.
 * @param props.tone - left-bar status. Default `neutral`.
 * @param props.onClick - when set, the card is a button with a focus ring.
 * @returns the card.
 */
export function StatCard({ label, value, note, tone = 'neutral', onClick }: {
  label: string
  value: ReactNode
  note?: string | undefined
  tone?: StatusTone | undefined
  onClick?: (() => void) | undefined
}) {
  const body = (
    <>
      <span className={css.statLabel}>{label}</span>
      <span className={css.statValue}>{value}</span>
      {note ? <span className={css.statNote} title={note}>{note}</span> : null}
    </>
  )
  if (onClick) {
    return <button type="button" className={css.stat} data-tone={tone} onClick={onClick}>{body}</button>
  }
  return <div className={css.stat} data-tone={tone}>{body}</div>
}

/**
 * Equal cards, four per row. At a container width of 900px or less, two per row;
 * at 420px or less, one. A short last row stretches so it does not leave empty cells.
 * @param props.children - the cards, usually `StatCard`s.
 * @returns the grid, or nothing when there are no cards.
 */
export function StatGrid({ children }: { children: ReactNode }) {
  const items = Children.toArray(children)
  if (items.length === 0) return null
  return (
    <div className={css.statGrid}>
      {items.map((child, index) => (
        <div key={index} className={css.statSlot}>{child}</div>
      ))}
    </div>
  )
}

/**
 * One status tag. Only four tones; keep the text to 6 characters and at most two badges in a row.
 * @param props.tone - success, caution, failure, or neutral.
 * @param props.children - the short label.
 * @returns the badge.
 */
export function Badge({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return <span className={css.badge} data-tone={tone}>{children}</span>
}

/**
 * A weakened identifier. Hover shows the full name; click or Enter/Space copies it.
 * A failed copy stays silent. Success briefly replaces the text with「已复制」.
 * @param props.value - the id that is copied.
 * @param props.label - readable name shown in the tooltip ahead of the id.
 * @returns the copy button.
 */
export function IdText({ value, label }: { value: string; label?: string | undefined }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearTimeout(timer.current)
    }
  }, [])
  const title = label && label !== value ? `${label}（${value}）` : value
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      if (!mounted.current) return
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => { setCopied(false) }, COPY_MS)
    } catch {
      // Clipboard missing, denied, or the document is not focused.
    }
  }
  return (
    <button type="button" className={css.id} {...(copied ? { 'data-copied': '' } : {})} title={title} aria-live="polite" onClick={event => { event.stopPropagation(); void copy() }}>
      <span className={css.idText}>{copied ? '已复制' : value}</span>
    </button>
  )
}

/**
 * One left-aligned sentence plus an optional next step, in place of the missing content.
 * @param props.children - the explanation.
 * @param props.action - the next step (a button or a link).
 * @returns the empty state.
 */
export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className={css.emptyState}>
      {children ? <div className={css.emptyText}>{children}</div> : null}
      {action ? <div className={css.emptyAction}>{action}</div> : null}
    </div>
  )
}

/**
 * First `initial` items (default 3), then「展开其余 M 条」/「收起」.
 * Nothing is drawn when `items` is empty. No toggle when every item is already visible.
 * @param props.items - the full list.
 * @param props.initial - how many to show before the toggle.
 * @param props.render - one item. Index is its position in the full list.
 * @param props.moreLabel - replaces the default expand label; receives the hidden count.
 * @returns the folded list.
 */
export function Collapsible<T>({ items, initial = 3, render, moreLabel }: {
  items: readonly T[]
  initial?: number | undefined
  render: (item: T, index: number) => ReactNode
  moreLabel?: ((rest: number) => string) | undefined
}) {
  const [open, setOpen] = useState(false)
  if (items.length === 0) return null
  const limit = Number.isFinite(initial) ? Math.max(0, Math.trunc(initial)) : 3
  const rest = Math.max(0, items.length - limit)
  const shown = open || rest === 0 ? items : items.slice(0, limit)
  const expand = moreLabel ? moreLabel(rest) : `展开其余 ${rest} 条`
  return (
    <div className={css.collapse}>
      {shown.map((item, index) => (
        <Fragment key={index}>{render(item, index)}</Fragment>
      ))}
      {rest > 0 ? (
        <button type="button" className={css.textButton} aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
          {open ? '收起' : expand}
        </button>
      ) : null}
    </div>
  )
}

/**
 * One caution line at the top of a view. Sample, synthetic and custom data use a warn left border.
 * Warehouse data is real enough not to repeat the banner; this returns null.
 * @param props.kind - `sample` | `synthetic` | `warehouse` | `custom`.
 * @param props.text - the one-sentence caution. Blank text draws nothing.
 * @returns the banner, or null.
 */
export function DataSourceBanner({ kind, text }: { kind: DataSourceKind; text: string }) {
  if (kind === 'warehouse' || text.trim() === '') return null
  return <p className={css.banner} data-kind={kind} role="note">{text}</p>
}

/**
 * A provisional decision: the title (or the first 20 characters of the text) and a weakened key.
 * With neither title nor text, only the key is shown.
 * @param props.decisionKey - decision key, copied from the id.
 * @param props.title - 12–20 character title from the decision table.
 * @param props.text - decision text, used only when there is no title.
 * @returns the label.
 */
export function DecisionLabel({ decisionKey, title, text }: {
  decisionKey: string
  title?: string | undefined
  text?: string | undefined
}) {
  const shown = decisionText(title, text, decisionKey)
  return (
    <span className={css.decision}>
      {shown.lead !== null ? <span className={css.decisionLead}>{shown.lead}</span> : null}
      <IdText value={shown.key} {...(shown.lead !== null ? { label: shown.lead } : {})} />
    </span>
  )
}

/**
 * A two-column definition list. Labels use `--dsa-font-label`, values `--dsa-font-body`.
 * At a container width of 420px or less the pairs stack.
 * @param props.rows - label, value pairs.
 * @returns the list, or nothing when there are no rows.
 */
export function KeyValue({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  if (rows.length === 0) return null
  return (
    <dl className={css.kv}>
      {rows.map((row, index) => (
        <div key={`${row.label}\0${index}`} className={css.kvRow}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * A row of disclosure toggles (docs/ui-guidelines.md 4.10, layer 2). Each toggle names what it opens and how many;
 * its content appears under the row, in the order of the toggles. An optional lead sits at the start of the row.
 * Items without content are left out; nothing is drawn when no item and no lead remain.
 * @param props.items - `label` is the closed text (“其余 7 项通过”), `openLabel` the open text (default「收起」+ label).
 * @param props.lead - text before the toggles, e.g. the most important risk.
 * @returns the row and the opened contents.
 */
export function DisclosureRow({ items, lead }: {
  items: readonly { id: string; label: string; openLabel?: string | undefined; content: ReactNode; initiallyOpen?: boolean | undefined }[]
  lead?: ReactNode | undefined
}) {
  const base = useId()
  const shown = items.filter(item => item.content !== null && item.content !== undefined && item.content !== false)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(shown.filter(item => item.initiallyOpen).map(item => item.id)))
  if (shown.length === 0 && !lead) return null
  const toggle = (id: string) => {
    setOpen(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  return (
    <div className={css.disclosure}>
      <div className={css.disclosureRow}>
        {lead ? <span className={css.disclosureLead}>{lead}</span> : null}
        {shown.map(item => {
          const isOpen = open.has(item.id)
          return (
            <button
              key={item.id}
              type="button"
              className={css.disclosureToggle}
              aria-expanded={isOpen}
              aria-controls={`${base}-${item.id}`}
              onClick={() => { toggle(item.id) }}
            >
              <IconChevronDownOutlineRegular size={12} className={isOpen ? undefined : css.chevronClosed} />
              {isOpen ? (item.openLabel ?? `收起${item.label}`) : item.label}
            </button>
          )
        })}
      </div>
      {shown.map(item => (open.has(item.id)
        ? <div key={item.id} id={`${base}-${item.id}`} className={css.disclosureBody}>{item.content}</div>
        : null))}
    </div>
  )
}

/**
 * A small ⓘ that explains something on hover or keyboard focus; a click pins it (touch screens).
 * Layer 3 of docs/ui-guidelines.md 4.10: explanations, identifiers, data notes. Never an action.
 * @param props.label - accessible name of the button, e.g.「数据说明」.
 * @param props.text - the explanation.
 * @returns the button with its tooltip.
 */
export function InfoTip({ label, text }: { label: string; text: string }) {
  if (!text.trim()) return null
  return (
    <Tooltip label={text} side="top" portal openOnClick maxWidth={320}>
      <button type="button" className={css.infoTip} aria-label={`${label}：${text}`}>
        <IconInfoOutlineRegular size={14} />
      </button>
    </Tooltip>
  )
}

/**
 * Key numbers on one line (layer 1 of docs/ui-guidelines.md 4.10), in place of large stat cards inside a chat card.
 * A tone colours the value; the note says the same in words, so the line reads without colour.
 * @param props.items - label, value, optional short note and tone.
 * @returns the line, or nothing when empty.
 */
export function StatLine({ items }: { items: readonly { label: string; value: ReactNode; note?: string | undefined; tone?: StatusTone | undefined }[] }) {
  if (items.length === 0) return null
  return (
    <p className={css.statLine}>
      {items.map((item, index) => (
        <span key={`${item.label}:${index}`} className={css.statItem}>
          <span className={css.statItemLabel}>{item.label}</span>
          <span className={css.statItemValue} data-tone={item.tone ?? 'neutral'}>{item.value}</span>
          {item.note ? <span className={css.statItemNote}>{item.note}</span> : null}
        </span>
      ))}
    </p>
  )
}

/**
 * A one-line notice with an optional action (结果不完整 with 去补映射, the month hint). Not an error: role note.
 * @param props.text - the line.
 * @param props.action - button label and handler.
 */
export function Notice({ text, action }: { text: string; action?: { label: string; onClick: () => void } | undefined }) {
  return (
    <p className={css.notice} role="note">
      <span>{text}</span>
      {action ? <button type="button" className={css.noticeAction} onClick={action.onClick}>{action.label}</button> : null}
    </p>
  )
}
