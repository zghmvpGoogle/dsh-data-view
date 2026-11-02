/** Injected faces and prop aliases shared by the workbench components. */
import type { DsaMeta, TraceRecord } from '@dsa/fixtures'
import type { InjectFace, PropsLocale, PropsStore, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { AnalysisTab, LibraryTab, WorkbenchStore } from './store.ts'
import type { NS } from './locales.ts'

/** A computation to show: a fixture trace record, or a trace id of a stored engine run (fetched from the Host). */
export type TraceTarget = TraceRecord | { readonly runId: string; readonly traceId: string }

/** Navigation callbacks every workbench surface receives. */
export interface WorkbenchInjected {
  /** Show one computation in the right Sidebar's 计算过程 tab. */
  openTrace: (trace: TraceTarget) => void
  /** Select the metric library page, optionally at one tab and metric. `results` opens 数据分析 instead. */
  openLibrary: (tab?: LibraryTab, metric?: string) => void
  /** Select the 数据分析 page, optionally on 考核结果, 对账与回测, 版本影响, or 看板. */
  openAnalysis: (tab?: AnalysisTab) => void
  /** Show a conversation's 结果 tab, on one result (its `resultRef`) or the newest. Clears 用户关过 for that conversation. */
  openResult: (sessionId: string, ref?: string) => void
  /**
   * A card with a `resultRef` settled. `live` is true when this page watched the call run; the workbench decides
   * whether the 结果 tab opens, switches or only counts it (results/announce.ts).
   */
  noteResult: (sessionId: string, ref: string, live: boolean) => void
  /** Select 数据分析 → 看板, on one board when given. */
  openBoardPage: (boardId?: string) => void
  /** The conversation a session-scoped surface belongs to; absent on the library page. */
  sessionId?: string
}

/** The `dsa` translate function. */
export type DsaT = TranslateNS<typeof NS>

/** Full props of a workbench tool view. */
export type DsaToolProps = ToolCallViewProps
  & PropsLocale<typeof NS>
  & PropsStore<WorkbenchStore>
  & InjectFace<WorkbenchInjected>

/** What every card body receives besides its meta. */
export interface CardContext {
  readonly t: DsaT
  readonly openTrace: (trace: TraceTarget) => void
  readonly openLibrary: (tab?: LibraryTab, metric?: string) => void
  readonly openAnalysis?: (tab?: AnalysisTab) => void
  readonly openResult?: WorkbenchInjected['openResult']
  readonly sessionId?: string
  readonly traces: Readonly<Record<string, TraceRecord>>
}

/**
 * Read the workbench meta of a settled call, falling back to a JSON text
 * result that carries `meta` for logs written before metadata projection.
 * @param block - settled or running call block.
 * @returns the meta when the call is settled and well formed.
 */
export function readMeta(block: { readonly meta?: unknown; readonly content?: readonly { readonly type: string; readonly text?: string }[] }): DsaMeta | undefined {
  const meta = block.meta
  if (isDsaMeta(meta)) return meta
  return undefined
}

function isDsaMeta(value: unknown): value is DsaMeta {
  if (typeof value !== 'object' || value === null || !('kind' in value)) return false
  const kind = (value as { kind: unknown }).kind
  return typeof kind === 'string' && kind.startsWith('dsa/')
}
