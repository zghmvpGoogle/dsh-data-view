/** Long values: show a short prefix, expand the rest in place. */
import { useState } from 'react'
import css from './changes.module.css'

/**
 * Short text as-is; longer text folded behind 展开 / 收起.
 * @param props.text - the full value.
 * @param props.limit - code points shown before folding. `0` hides the preview.
 * @param props.more - expand label when there is no preview.
 * @returns the text, plus a button when it is longer than `limit`.
 */
export function FoldText({ text, limit = 42, more = '展开' }: { text: string; limit?: number; more?: string }) {
  const chars = Array.from(text)
  const [open, setOpen] = useState(false)
  if (chars.length <= limit) return <span className={css.fold}>{text}</span>
  const preview = limit <= 0 ? '' : `${chars.slice(0, limit).join('')}…`
  return (
    <span className={css.fold}>
      {open ? text : preview}
      {preview && !open ? ' ' : null}
      <button
        type="button"
        className={css.more}
        aria-expanded={open}
        onClick={event => { event.stopPropagation(); setOpen(value => !value) }}
      >
        {open ? '收起' : more}
      </button>
    </span>
  )
}
