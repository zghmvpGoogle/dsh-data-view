/**
 * 版本对比: two versions side by side, scheme differences grouped by object, engine impact with signed deltas.
 */
import { useContext, useMemo, useState } from 'react'
import { libraryRemote, type LibrarySummary, type VersionComparison } from '../../remote.ts'
import { describeDataSource } from '../../parts/data-source.ts'
import { Badge, Collapsible, DataSourceBanner, EmptyState, IdText, KeyValue, StatCard, StatGrid, type DataSourceKind } from '../common/ui.tsx'
import { Chips } from '../common/primitives.tsx'
import { useCached } from '../data/cache.ts'
import { VersionContext } from '../data/index.ts'
import { FoldText } from '../changes/FoldText.tsx'
import { deltaTone, describeValue, fieldLabel, fixedNumber, objectLabel, signedNumber } from '../changes/fields.ts'
import css from './compare.module.css'

const KIND: Record<string, string> = {
  gradeRule: '评级规则', scoringRule: '计分规则', target: '目标值', payoutRule: '奖惩规则', override: '覆盖规则',
  metric: '指标', measure: '度量', entity: '实体', aggregation: '汇总',
}
const KIND_ORDER = ['scoringRule', 'gradeRule', 'payoutRule', 'override', 'metric', 'measure', 'target', 'entity', 'aggregation']
const CHANGE: Record<string, { label: string; tone: 'warn' | 'ok' | 'error' }> = {
  changed: { label: '改动', tone: 'warn' }, added: { label: '新增', tone: 'ok' }, removed: { label: '删除', tone: 'error' },
}
const STATE: Record<string, string> = { current: '当前', draft: '草稿', archived: '历史' }

const cityOf = (version: LibrarySummary): string => version.scope.values.join('、')
const nameOf = (version: LibrarySummary): string => `${cityOf(version)} · ${version.period} · ${STATE[version.state] ?? '历史'}`
const toneClass = (value: number | null): string => {
  const tone = deltaTone(value)
  return tone === 'up' ? css.up ?? '' : tone === 'down' ? css.down ?? '' : css.flat ?? ''
}

type DiffField = NonNullable<VersionComparison['diff']['objects'][number]['fields']> extends readonly (infer T)[] ? T : never

/** The version that comes right before `version` for the same city, else any other version. */
export function defaultFrom(versions: LibrarySummary[], version: LibrarySummary): LibrarySummary | undefined {
  const city = cityOf(version)
  const earlier = versions.filter(item => cityOf(item) === city && item.period < version.period).sort((a, b) => b.period.localeCompare(a.period))[0]
  return earlier ?? versions.find(item => item.versionId !== version.versionId)
}

function sourceKind(result: VersionComparison): DataSourceKind {
  if (result.input === 'sample') return 'sample'
  if (result.input === 'warehouse') return /合成/.test(result.runs.from.label) ? 'synthetic' : 'warehouse'
  return 'custom'
}

function objectTitle(name: string, id: string): { name: string; id?: string } {
  if (name && /[\u4e00-\u9fff]/.test(name)) return { name, id }
  return objectLabel(id || name)
}

function Impact({ result }: { result: VersionComparison }) {
  const [all, setAll] = useState(false)
  const summary = result.impact.summary
  const changed = result.impact.stations.filter(row => row.totalDelta || row.gradeChanged || row.netDelta)
  const rows = all ? result.impact.stations : changed
  return (
    <div className={css.stack}>
      <StatGrid>
        <StatCard label="总分变化" value={String(summary.totalChanged)} note={`共 ${summary.stations} 个站点`} tone={summary.totalChanged > 0 ? 'warn' : 'ok'} />
        <StatCard label="评级变化" value={String(summary.gradeChanged)} note="个站点" tone={summary.gradeChanged > 0 ? 'warn' : 'neutral'} />
        <StatCard label="奖金变化" value={String(summary.payoutChanged)} note="个站点" tone={summary.payoutChanged > 0 ? 'warn' : 'neutral'} />
        <StatCard label="最大分差" value={signedNumber(summary.maxTotalDelta, 2)} note="单个站点" tone={summary.maxTotalDelta > 0 ? 'ok' : summary.maxTotalDelta < 0 ? 'error' : 'neutral'} />
      </StatGrid>
      <KeyValue rows={[
        { label: '奖金包（元）', value: <span className={css.num}>{fixedNumber(summary.poolBefore, 0)} → {fixedNumber(summary.poolAfter, 0)}</span> },
        { label: '净奖惩合计（元）', value: <span className={css.num}>{fixedNumber(summary.netBefore, 0)} → {fixedNumber(summary.netAfter, 0)}</span> },
      ]} />
      <p className={css.note}>两个版本用同一批站点各算一遍，下表是前后结果。</p>
      <Chips
        label="站点范围"
        value={all ? 'all' : 'changed'}
        onPick={value => { setAll(value === 'all') }}
        options={[{ value: 'changed', label: `有变化 ${changed.length}` }, { value: 'all', label: `全部 ${summary.stations}` }]}
      />
      {rows.length === 0 ? <EmptyState>这批站点的总分、评级和奖金没有变化。</EmptyState> : (
        <>
          <div className={css.wide}>
            <table className={css.table}>
              <thead>
                <tr>
                  <th>站点</th>
                  <th className={css.num}>总分 前</th>
                  <th className={css.num}>后</th>
                  <th className={css.num}>变化</th>
                  <th>评级</th>
                  <th className={css.num}>净奖惩 前</th>
                  <th className={css.num}>后</th>
                  <th className={css.num}>变化</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.station}>
                    <td>{row.name}</td>
                    <td className={css.num}>{fixedNumber(row.before?.total ?? null)}</td>
                    <td className={css.num}>{fixedNumber(row.after?.total ?? null)}</td>
                    <td className={`${css.num} ${toneClass(row.totalDelta)}`}>{signedNumber(row.totalDelta, 3)}</td>
                    <td>{row.gradeChanged ? `${row.before?.grade ?? '—'} → ${row.after?.grade ?? '—'}` : (row.after?.grade ?? '—')}</td>
                    <td className={css.num}>{fixedNumber(row.before?.net ?? null)}</td>
                    <td className={css.num}>{fixedNumber(row.after?.net ?? null)}</td>
                    <td className={`${css.num} ${toneClass(row.netDelta)}`}>{signedNumber(row.netDelta)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className={css.narrow}>
            {rows.map(row => (
              <li key={row.station} className={css.station}>
                <div className={css.stationName}>{row.name}</div>
                <dl className={css.metrics}>
                  <div>
                    <dt>总分</dt>
                    <dd className={toneClass(row.totalDelta)}>{fixedNumber(row.before?.total ?? null)} → {fixedNumber(row.after?.total ?? null)} <span>{signedNumber(row.totalDelta, 3)}</span></dd>
                  </div>
                  <div>
                    <dt>评级</dt>
                    <dd>{row.before?.grade ?? '—'} → {row.after?.grade ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>净奖惩</dt>
                    <dd className={toneClass(row.netDelta)}>{fixedNumber(row.before?.net ?? null)} → {fixedNumber(row.after?.net ?? null)} <span>{signedNumber(row.netDelta)}</span></dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function FieldLine({ field }: { field: DiffField }) {
  const label = fieldLabel(field.path)
  const before = field.change === 'added' ? '—' : describeValue(field.from)
  const after = field.change === 'removed' ? '—' : describeValue(field.to)
  return (
    <div className={css.fieldRow}>
      <span className={css.fieldName}>
        {label.label}
        {label.id ? <IdText value={label.id} label={label.label} /> : null}
      </span>
      <span className={css.before}><span className={css.mini}>之前 </span><FoldText text={before} /></span>
      <span className={css.after}><span className={css.mini}>之后 </span><FoldText text={after} /></span>
    </div>
  )
}

function Differences({ result }: { result: VersionComparison }) {
  const { counts, objects, truncated } = result.diff
  const groups = useMemo(() => {
    const map = new Map<string, typeof objects>()
    for (const object of objects) {
      const list = map.get(object.kind) ?? []
      list.push(object)
      map.set(object.kind, list)
    }
    const order = [...KIND_ORDER.filter(kind => map.has(kind)), ...[...map.keys()].filter(kind => !KIND_ORDER.includes(kind))]
    return order.map(kind => ({ kind, label: KIND[kind] ?? '对象', items: map.get(kind) ?? [] }))
  }, [objects])
  return (
    <div className={css.stack}>
      <p className={css.lead}>改动 {counts.changed}，新增 {counts.added}，删除 {counts.removed}，未变 {counts.unchanged}。</p>
      <p className={css.note}>不比较原文引用、疑点和用例。覆盖规则的有效期随月份变化，不算差异。</p>
      {objects.length === 0 ? <EmptyState>两个版本的方案一致。可以看引擎影响，确认分数有没有变。</EmptyState> : null}
      {groups.map(group => (
        <section key={group.kind} className={css.group}>
          <h3 className={css.groupTitle}>{group.label} · {group.items.length}</h3>
          {group.items.map(object => {
            const title = objectTitle(object.name, object.id)
            const change = CHANGE[object.change]
            const fields = object.fields ?? []
            return (
              <article key={`${object.kind}:${object.id}`} className={css.object}>
                <header className={css.objectHead}>
                  <span className={css.name}>{title.name}</span>
                  {change ? <Badge tone={change.tone}>{change.label}</Badge> : null}
                  <IdText value={object.id} label={title.name} />
                </header>
                {fields.length === 0 ? <p className={css.note}>{object.change === 'added' ? '这是新增的对象。' : object.change === 'removed' ? '这是删除的对象。' : '字段没有列出。'}</p> : (
                  <>
                    <div className={css.fieldHead} aria-hidden><span>字段</span><span>之前</span><span>之后</span></div>
                    <Collapsible items={fields} initial={3} render={field => <FieldLine field={field} />} />
                  </>
                )}
                {object.fieldCount && object.fieldCount > fields.length ? <p className={css.note}>还有 {object.fieldCount - fields.length} 处没有列出。</p> : null}
              </article>
            )
          })}
        </section>
      ))}
      {truncated ? <p className={css.note}>对象很多，只列出前 {objects.length} 个。</p> : null}
    </div>
  )
}

type Part = 'impact' | 'diff'

/**
 * Render the version comparison.
 * @returns the pickers and the comparison of the two chosen versions.
 */
export function CompareView() {
  const selected = useContext(VersionContext)
  const list = useCached<LibrarySummary[]>('list', () => libraryRemote().list())
  const versions = useMemo(() => [...(list.data ?? [])].sort((a, b) => b.period.localeCompare(a.period) || cityOf(a).localeCompare(cityOf(b))), [list.data])
  const to = versions.find(item => item.versionId === selected)
  const [pickedFrom, setPickedFrom] = useState('')
  const [pickedTo, setPickedTo] = useState('')
  const [part, setPart] = useState<Part>('impact')
  const toId = pickedTo || to?.versionId || ''
  const target = versions.find(item => item.versionId === toId)
  const fromId = pickedFrom || (target ? defaultFrom(versions, target)?.versionId : undefined) || ''
  const ready = fromId !== '' && toId !== '' && fromId !== toId
  const result = useCached<VersionComparison>(ready ? `compare:${fromId}:${toId}` : null, () => libraryRemote().compare(fromId, toId, undefined))
  const described = result.data ? describeDataSource(result.data.input === 'warehouse' ? 'warehouse' : result.data.input, result.data.runs.from.label) : null

  if (list.loading) return <p className={css.note}>正在读取版本…</p>
  if (versions.length < 2) return <EmptyState>没有第二个版本。再导入另一个月份或城市后，就可以并排比较。</EmptyState>
  return (
    <div className={css.view}>
      {result.data && described ? <DataSourceBanner kind={sourceKind(result.data)} text={described.note} /> : null}
      <div className={css.pickers}>
        <label className={css.field}>
          <span className={css.label}>之前</span>
          <select className={css.select} value={fromId} onChange={event => { setPickedFrom(event.target.value) }} aria-label="对比的起点版本">
            {versions.map(item => <option key={item.versionId} value={item.versionId}>{nameOf(item)}</option>)}
          </select>
        </label>
        <span className={css.arrow} aria-hidden>→</span>
        <label className={css.field}>
          <span className={css.label}>之后</span>
          <select className={css.select} value={toId} onChange={event => { setPickedTo(event.target.value) }} aria-label="对比的终点版本">
            {versions.map(item => <option key={item.versionId} value={item.versionId}>{nameOf(item)}</option>)}
          </select>
        </label>
      </div>
      {result.data ? <p className={css.note}>{result.data.sameCity ? '同一城市的两个月份。' : '两个城市。'}</p> : null}
      {!ready ? <EmptyState>请选两个不同的版本。左边是改之前，右边是改之后。</EmptyState> : null}
      {ready && result.loading ? <p className={css.note}>正在用两个版本各算一遍…</p> : null}
      {ready && result.error ? <p className={css.error}>对比失败。重新选择版本再试。</p> : null}
      {ready && result.data ? (
        <>
          <Chips
            label="对比内容"
            value={part}
            onPick={value => { setPart(value) }}
            options={[
              { value: 'impact', label: `引擎影响 ${result.data.impact.summary.totalChanged}` },
              { value: 'diff', label: `方案差异 ${result.data.diff.counts.changed + result.data.diff.counts.added + result.data.diff.counts.removed}` },
            ]}
          />
          {part === 'impact' ? <Impact result={result.data} /> : <Differences result={result.data} />}
        </>
      ) : null}
    </div>
  )
}
