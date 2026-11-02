/** Saved result boards. Opening one recomputes on the current data source and shows it on the right. */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { BoardRecord } from '@dsa/library-host/src/types.ts'
import type { WorkbenchInjected } from '../contract.ts'
import { libraryRemote } from '../remote.ts'
import css from './BoardsView.module.css'

/**
 * List boards saved from the right-hand preview.
 * @param props.openBoard - opens the recomputed run on the right.
 * @returns the list.
 */
export function BoardsView({ openBoard }: { openBoard: WorkbenchInjected['openBoard'] }) {
  const [boards, setBoards] = useState<BoardRecord[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')

  const load = () => {
    void libraryRemote().boards().then(setBoards).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : '看板读取失败')
    })
  }
  useEffect(load, [])

  const open = async (board: BoardRecord) => {
    setBusy(board.id)
    setError('')
    try {
      const summary = await libraryRemote().compute(board.versionId)
      openBoard({ runId: summary.id, title: board.title, versionId: board.versionId })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '重算失败')
    } finally {
      setBusy('')
    }
  }

  if (boards.length === 0 && !error) {
    return <p className={css.lead}>还没有看板。在对话里算出结果后，右侧预览里点「存为看板」。</p>
  }
  return (
    <section className={css.stack} aria-label="看板">
      <p className={css.lead}>{boards.length} 块看板。打开时按当前数据重算，不使用保存时的数字。</p>
      {error ? <p className={css.error} role="alert">{error}</p> : null}
      <ul className={css.list}>
        {boards.map(board => (
          <li key={board.id} className={css.item}>
            <div>
              <div className={css.title}>{board.title}</div>
              <div className={css.meta}>{board.city} · {board.period}</div>
            </div>
            <Button size="sm" disabled={busy === board.id} onClick={() => { void open(board) }}>{busy === board.id ? '正在计算…' : '打开'}</Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
