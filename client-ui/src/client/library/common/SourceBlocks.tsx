/** Original scheme text, block by block, with the surrounding blocks on demand. */
import { useState } from 'react'
import { useModel, useSource } from '../data/index.ts'
import { IdText } from './ui.tsx'
import css from './common.module.css'
import { errorText } from '../../parts/error-text.ts'

function blockLabel(section: string | undefined): string {
  return section ? `原文 ${section}` : '原文块'
}

function Context({ address }: { address: string }) {
  const { data, loading, error } = useSource(address)
  if (loading) return <p className={css.context}>正在读取上下文…</p>
  if (error) return <p className={css.context}>上下文读取失败：{errorText(error)}</p>
  if (!data || data.context.length === 0) return <p className={css.context}>没有同节的相邻块。</p>
  return (
    <ul className={css.context}>
      {data.context.map(block => (
        <li key={block.id} className={block.id === address ? css.contextHit : undefined}>
          <IdText value={block.id} label={blockLabel(block.section)} />　{block.text}
        </li>
      ))}
    </ul>
  )
}

/**
 * The text of each source block id, with a toggle that loads its neighbours
 * through `dsaLibrary.source`. Block numbers are identifiers, not headings.
 * @param props.ids - source block ids (b12, b12r3c4, b12i2).
 * @param props.empty - what to say when there are none.
 * @returns the quoted blocks.
 */
export function SourceBlocks({ ids, empty = '没有登记原文出处。' }: { ids: readonly string[]; empty?: string }) {
  const { blocks } = useModel()
  const [open, setOpen] = useState<string>('')
  if (ids.length === 0) return <p className={`${css.muted} ${css.small}`}>{empty}</p>
  return (
    <>
      {ids.map(id => {
        const block = blocks.get(id)
        return (
          <div key={id}>
            <blockquote className={css.quote}>
              <div className={css.quoteHead}>
                <IdText value={id} label={blockLabel(block?.section)} />
                <span>{block?.section || '—'}</span>
                <button type="button" className={css.linkButton} aria-expanded={open === id} onClick={() => { setOpen(open === id ? '' : id) }}>
                  {open === id ? '收起上下文' : '上下文'}
                </button>
              </div>
              {block?.text ?? '（库内没有这一块原文）'}
            </blockquote>
            {open === id ? <Context address={id} /> : null}
          </div>
        )
      })}
    </>
  )
}

/**
 * The same blocks behind a disclosure, for list rows.
 * @param props.ids - source block ids.
 * @returns the disclosure.
 */
export function SourceDetails({ ids }: { ids: readonly string[] }) {
  const [shown, setShown] = useState(false)
  if (ids.length === 0) return null
  return (
    <div>
      <button type="button" className={css.linkButton} aria-expanded={shown} onClick={() => { setShown(!shown) }}>
        {shown ? '收起原文' : `原文 ${ids.length} 块`}
      </button>
      {shown ? <SourceBlocks ids={ids} /> : null}
    </div>
  )
}
