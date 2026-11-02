/**
 * Right-sidebar 结果: the conversation's latest calculation, recomputed on refresh.
 * A saved board stores the version and title only; opening it runs compute again.
 */
import { useEffect, useState } from 'react'
import { Button, IconGaugeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SidebarRightNavigationParams } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { RunResults } from '@dsa/library-host/src/types.ts'
import type { WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import { libraryRemote } from '../remote.ts'
import { currentBoard, publishBoard, subscribeBoard, type BoardTarget } from './live.ts'
import css from './BoardPanel.module.css'

/** Tab kind and registration id of the result preview. */
export const BOARD_KIND = 'dsa-board'
export const BOARD_TYPE_ID = '@dsa/client-ui/board'

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** The run the 结果 tab opened with. Later computes replace it through publishBoard. */
    'dsa-board': { runId: string; title?: string; versionId?: string }
  }
}

type BoardPanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<WorkbenchInjected>

function targetOf(params: SidebarRightNavigationParams): BoardTarget | null {
  if (params === undefined || !('runId' in params) || typeof params.runId !== 'string') return null
  return {
    runId: params.runId,
    title: typeof params.title === 'string' && params.title ? params.title : '结果',
    ...(typeof params.versionId === 'string' ? { versionId: params.versionId } : {}),
  }
}

function scoreText(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

/**
 * Render the live result preview.
 * @param props - tab parameters and navigation into 计算过程.
 * @returns the station table of the current run.
 */
export function BoardPanel({ useTabInfo, openTrace }: BoardPanelProps) {
  const opened = targetOf(useTabInfo().tab.navigation.params) ?? currentBoard()
  const [target, setTarget] = useState<BoardTarget | null>(opened)
  const [data, setData] = useState<RunResults | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState('')

  useEffect(() => subscribeBoard(setTarget), [])

  useEffect(() => {
    if (!target) return
    let cancel = false
    setError('')
    setData(null)
    void libraryRemote().results(target.runId).then(view => {
      if (cancel) return
      if (!view) setError('这次运行已经不在了，点刷新再算一次。')
      else setData(view)
    }).catch((reason: unknown) => {
      if (!cancel) setError(reason instanceof Error ? reason.message : '结果读取失败')
    })
    return () => { cancel = true }
  }, [target])

  const refresh = async () => {
    const versionId = target?.versionId || data?.versionId
    if (!versionId) return
    setBusy(true)
    setSaved('')
    setError('')
    try {
      const summary = await libraryRemote().compute(versionId)
      publishBoard({ runId: summary.id, title: target?.title || '结果', versionId })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '重算失败')
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    const versionId = target?.versionId || data?.versionId
    if (!versionId) return
    setBusy(true)
    setError('')
    try {
      const board = await libraryRemote().saveBoard({ versionId, title: target?.title || data?.city || '结果' })
      setSaved(`已保存「${board.title}」，在数据分析的看板里打开会按当前数据重算。`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  if (!target) {
    return <div className={css.empty}><IconGaugeOutlineRegular size={20} /><span>算出结果后，这里会展开预览。</span></div>
  }

  const rows = [...(data?.stations ?? [])].sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity)).slice(0, 40)
  return (
    <article className={css.panel} aria-label="结果">
      <header className={css.header}>
        <h2 className={css.title}>{target.title}</h2>
        <p className={css.note}>{data ? `${data.city} · ${data.label} · ${data.summary.stations} 个站点` : '正在读取…'}</p>
        <div className={css.actions}>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => { void refresh() }}>{busy ? '正在计算…' : '刷新'}</Button>
          <Button size="sm" disabled={busy || !data} onClick={() => { void save() }}>存为看板</Button>
        </div>
      </header>
      {error ? <p className={css.error} role="alert">{error}</p> : null}
      {saved ? <p className={css.note}>{saved}</p> : null}
      {data && data.summary.missing > 0 ? <p className={css.note}>{data.summary.missing} 个站点有缺分。映射没验证的结果仍标在计算过程里。</p> : null}
      {data ? (
        <table className={css.table}>
          <thead>
            <tr><th>站点</th><th>总分</th><th>评级</th></tr>
          </thead>
          <tbody>
            {rows.map(station => (
              <tr key={station.id}>
                <td>{station.name}</td>
                <td>
                  {station.totalTrace ? (
                    <button type="button" className={css.link} onClick={() => { openTrace({ runId: data.runId, traceId: station.totalTrace as string }) }}>{scoreText(station.total)}</button>
                  ) : scoreText(station.total)}
                </td>
                <td>{station.grade ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {data && data.stations.length > rows.length ? <p className={css.note}>还有 {data.stations.length - rows.length} 个站点，完整表在数据分析的考核结果里。</p> : null}
    </article>
  )
}

/** Tab chip for the result preview. */
export function BoardTitle() {
  return <><IconGaugeOutlineRegular size={14} />结果</>
}
