/**
 * The 计算过程 body for a trace of a stored engine run: the explain tree the Host returns for `{runId, traceId}`
 * (rule, inputs with links to the traces they came from, overrides, the decisions it relies on, the scheme text).
 * The tab is a resource tab at `dsh-resource://dsa-trace/<runId>/<traceId>`: dsh persists a tab's address (not its
 * navigation parameters) and the Host keeps the run, so the tab shows the same trace after a reload.
 */
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { Badge, Collapsible, IdText } from '../library/common/ui.tsx'
import type { WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import { useCached } from '../library/data/cache.ts'
import { libraryRemote, type TraceNode, type TraceView } from '../remote.ts'
import { provenanceOfRun, provenanceTone, provenanceView } from '../parts/provenance.ts'
import { DecisionList } from '../parts/DecisionList.tsx'
import { useDecisionLookup, useVersionLabel } from '../parts/lookups.ts'
import { fallbackVersionName, periodOfVersion, translateJargon } from '../parts/readable.ts'
import { formatTime } from '../parts/terms.ts'
import css from './TracePanel.module.css'
import { errorText } from '../parts/error-text.ts'

const KIND: Record<string, string> = { measure: '度量', metric: '指标', score: '得分', override: '覆盖规则', total: '总分', grade: '评级', payout: '奖惩', unknown: '未知' }

/** A trace value for people: scores and totals with a unit, small numbers rounded, ratios as they are stored. */
export function show(node: Pick<TraceNode, 'kind' | 'value'>): string {
  const v = node.value
  if (v === null || v === undefined) return '—'
  if (typeof v === 'number') {
    const n = Math.round(v * 10000) / 10000
    return node.kind === 'score' || node.kind === 'total' ? `${Math.round(v * 10) / 10} 分` : String(n)
  }
  return typeof v === 'string' ? v : JSON.stringify(v)
}

const showInput = (value: unknown): string => (value === null || value === undefined ? '—' : typeof value === 'number' ? String(Math.round(value * 10000) / 10000) : typeof value === 'string' ? value : JSON.stringify(value))

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={css.section}>
      <h4 className={css.sectionTitle}>{title}</h4>
      {children}
    </section>
  )
}

/** One node of the sub-step tree: a button that opens that trace, its children nested below. */
function objectLabel(names: Record<string, string>, object: string, kind: string): string {
  const named = names[object]
  if (named && named !== object) return named
  return KIND[kind] ?? '步骤'
}

function Step({ node, names, open, depth }: { node: TraceNode; names: Record<string, string>; open: (id: string) => void; depth: number }) {
  const label = objectLabel(names, node.object, node.kind)
  return (
    <li className={css.step}>
      <button type="button" className={css.stepButton} onClick={() => { open(node.id) }} aria-label={`查看 ${label} 的计算过程`}>
        <span className={css.stepKind}>{KIND[node.kind] ?? translateJargon(node.kind)}</span>
        <span className={css.stepName}>{label}</span>
        <span className={css.stepValue}>{show(node)}</span>
      </button>
      {node.children.length > 0 && depth > 0 ? (
        <ul className={css.steps}>{node.children.map(child => <Step key={child.id} node={child} names={names} open={open} depth={depth - 1} />)}</ul>
      ) : null}
    </li>
  )
}

/**
 * Render the trace of a stored run.
 * @param props.runId - the run.
 * @param props.traceId - the trace within it.
 * @param props.open - open another trace of the same run (a sub-step).
 * @returns the panel body.
 */
export function RunTrace({ runId, traceId, open }: { runId: string; traceId: string; open: (traceId: string) => void }) {
  const view = useCached<TraceView | null>(`trace:${runId}:${traceId}`, () => libraryRemote().trace(runId, traceId))
  const versionId = view.data?.versionId ?? null
  const versionLabel = useVersionLabel(versionId)
  const decisions = useDecisionLookup(versionId ? periodOfVersion(versionId) : null)
  if (view.loading) return <div className={css.empty} role="status">正在读取计算过程…</div>
  if (view.error) return <div className={css.empty} role="alert">计算过程读取失败：{errorText(view.error)}</div>
  const data = view.data
  if (!data) return <div className={css.empty} role="status">这次运行里没有这条计算过程，可能已被清理。请重新计算。</div>
  const { node, names } = data
  const provenance = provenanceOfRun({ source: data.source, label: data.label })
  const origin = provenanceView(provenance)
  const namedObject = names[node.object]
  const objectName = namedObject && namedObject !== node.object ? namedObject : ''
  const title = [data.station?.name, objectName].filter(Boolean).join(' · ') || (KIND[node.kind] ?? '计算过程')
  const versionName = versionLabel ?? fallbackVersionName(data.versionId)
  const assumed = provenance.kind !== 'warehouse'
  const sourceExtra = data.label && data.label !== origin.tag ? data.label.replace(origin.tag, '').replace(/^[·\s]+/, '').trim() : ''
  return (
    <article className={css.panel} aria-label={title}>
      <header className={css.header}>
        <span className={css.title}><span className={css.kind}>{KIND[node.kind] ?? translateJargon(node.kind)}</span>{title}</span>
        <div className={css.resultRow}>
          <span className={css.result}>{show(node)}</span>
          <span className={css.tags}>
            {assumed ? <Badge tone="error">假设</Badge> : null}
            <Badge tone={provenanceTone(provenance)}>{origin.tag}</Badge>
            <IdText value={node.id} label={title} />
          </span>
        </div>
      </header>

      <Section title="规则">
        <div className={css.formula}>{translateJargon(node.rule)}</div>
      </Section>

      {node.missing ? <p className={css.warning} role="alert">无法计算：{node.missing.detail}</p> : null}

      {node.inputs.length > 0 ? (
        <Section title="输入">
          <dl className={css.rows}>
            {node.inputs.map(input => (
              <div key={input.name} className={css.row}>
                <dt>{input.name}</dt>
                <dd>
                  {showInput(input.value)}
                  {input.from ? <button type="button" className={css.link} onClick={() => { open(input.from as string) }}>查看来源</button> : null}
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      ) : null}

      {node.overrides.length > 0 ? (
        <Section title="覆盖规则">
          <Collapsible
            items={node.overrides}
            render={id => {
              const name = names[id]
              const label = name && name !== id ? name : '覆盖规则'
              return (
                <span className={css.overrideLine}>
                  <span>{label}</span>
                  <IdText value={id} label={label} />
                </span>
              )
            }}
          />
        </Section>
      ) : null}

      {data.decisionKeys.length > 0 ? (
        <Section title="依赖的代确认口径">
          <DecisionList keys={data.decisionKeys} lookup={decisions} />
          <p className={css.note}>这些决策是助手按用户授权代为确认的暂定口径，不是方案发布方的答复。</p>
        </Section>
      ) : null}

      {node.children.length > 0 ? (
        <Section title="计算步骤">
          <ul className={css.steps}>{node.children.map(child => <Step key={child.id} node={child} names={names} open={open} depth={2} />)}</ul>
        </Section>
      ) : null}

      {data.sources.length > 0 ? (
        <Section title="方案原文">
          {data.sources.slice(0, 3).map(block => (
            <blockquote key={block.id} className={css.quote}>
              <span className={css.quoteRef}>
                <IdText value={block.id} />
                {block.section ? <span> · {block.section}</span> : null}
              </span>
              {block.text}
            </blockquote>
          ))}
        </Section>
      ) : null}

      <dl className={css.rows}>
        <div className={css.row}>
          <dt>方案版本</dt>
          <dd><span>{versionName}</span> <IdText value={data.versionId} label={versionName} /></dd>
        </div>
        {sourceExtra ? <div className={css.row}><dt>数据</dt><dd>{sourceExtra}</dd></div> : null}
        <div className={css.row}><dt>运行</dt><dd><IdText value={data.runId} label="运行" /></dd></div>
      </dl>
      <footer className={css.footer}>计算于 {formatTime(data.createdAt)}{origin.note ? ` · ${origin.note}` : ''}</footer>
    </article>
  )
}

/** Kind and registration id of the resource tab that shows a run's trace. */
export const RUN_TRACE_KIND = 'dsa-run-trace'
export const RUN_TRACE_TYPE_ID = '@dsa/client-ui/run-trace'

const PREFIX = 'dsh-resource://dsa-trace/'

/** The address of a run trace tab; the part dsh keeps across a reload. */
export function runTraceAddress(runId: string, traceId: string): string {
  return `${PREFIX}${runId}/${traceId.split('/').map(encodeURIComponent).join('/')}`
}

/** The run and trace an address names; null for anything else. */
export function parseRunTraceAddress(address: string): { runId: string; traceId: string } | null {
  if (!address.startsWith(PREFIX)) return null
  const [runId, ...rest] = address.slice(PREFIX.length).split('/')
  if (!runId || rest.length === 0) return null
  try { return { runId, traceId: rest.map(decodeURIComponent).join('/') } } catch { return null }
}

type RunTracePanelProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<WorkbenchInjected>

/**
 * The tab body: reads the run and trace from the tab's address.
 * @param props - tab information, copy, and workbench navigation.
 * @returns the trace of the run, or the empty state for an address that names none.
 */
export function RunTracePanel({ useTabInfo, t, openTrace }: RunTracePanelProps) {
  const target = parseRunTraceAddress(useTabInfo().tab.navigation.address)
  if (target === null) return <div className={css.empty}><span>{t('trace.empty')}</span></div>
  return <RunTrace runId={target.runId} traceId={target.traceId} open={traceId => { openTrace({ runId: target.runId, traceId }) }} />
}
