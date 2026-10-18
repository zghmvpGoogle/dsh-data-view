/**
 * 版本对比: pick two versions (two months of one city, or two cities) and see what differs in the scheme and what the
 * engine does with each on the same sample input, station by station. Both runs come from `dsaLibrary.compare`; nothing
 * is estimated here. Archived versions can be compared like any other.
 */
import { useContext, useMemo, useState } from 'react'
import { Tag } from '../../parts/Tag.tsx'
import { libraryRemote, type LibrarySummary, type VersionComparison } from '../../remote.ts'
import common from '../common/common.module.css'
import { Chips } from '../common/primitives.tsx'
import { useCached } from '../data/cache.ts'
import { VersionContext } from '../data/index.ts'
import { describeDataSource } from '../../parts/data-source.ts'
import css from './compare.module.css'

const KIND: Record<string, string> = {
  gradeRule: '评级规则', scoringRule: '计分规则', target: '目标值', payoutRule: '奖惩规则', override: '覆盖规则',
  metric: '指标', measure: '度量', entity: '实体', aggregation: '汇总',
}
const CHANGE: Record<string, { label: string; tone: 'warning' | 'success' | 'danger' }> = {
  changed: { label: '改动', tone: 'warning' }, added: { label: '新增', tone: 'success' }, removed: { label: '删除', tone: 'danger' },
}
const STATE: Record<string, string> = { current: '当前', draft: '草稿', archived: '历史' }

const cityOf = (v: LibrarySummary): string => v.scope.values.join('、')
const nameOf = (v: LibrarySummary): string => `${cityOf(v)} · ${v.period} · ${STATE[v.state] ?? '历史'}`

/** The text of a value in a field row. */
function show(value: unknown): string {
  if (value === undefined) return '—'
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

const fixed = (n: number | null, digits = 2): string => (n === null ? '—' : n.toFixed(digits))
const signed = (n: number | null, digits = 2): string => (n === null ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(digits)}`)
const tone = (n: number | null): string | undefined => (n === null || n === 0 ? undefined : n > 0 ? css.up : css.down)

/** The version that comes right before `version` for the same city, else any other version. */
export function defaultFrom(versions: LibrarySummary[], version: LibrarySummary): LibrarySummary | undefined {
  const city = cityOf(version)
  const earlier = versions.filter(v => cityOf(v) === city && v.period < version.period).sort((a, b) => b.period.localeCompare(a.period))[0]
  return earlier ?? versions.find(v => v.versionId !== version.versionId)
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className={css.stat}>
      <span className={css.label}>{label}</span>
      <span className={css.statValue}>{value}</span>
      {hint ? <span className={css.label}>{hint}</span> : null}
    </div>
  )
}

function Impact({ result }: { result: VersionComparison }) {
  const [all, setAll] = useState(false)
  const s = result.impact.summary
  const rows = all ? result.impact.stations : result.impact.stations.filter(x => x.totalDelta || x.gradeChanged || x.netDelta)
  return (
    <div className={common.stack}>
      <div className={css.cards}>
        <Stat label="总分变化的站点" value={`${s.totalChanged} / ${s.stations}`} hint={`最大 ${fixed(s.maxTotalDelta)} 分`} />
        <Stat label="评级变化的站点" value={`${s.gradeChanged} / ${s.stations}`} />
        <Stat label="奖金变化的站点" value={`${s.payoutChanged} / ${s.stations}`} />
        <Stat label="奖金包" value={`${fixed(s.poolBefore, 0)} → ${fixed(s.poolAfter, 0)}`} hint="元" />
        <Stat label="站点净奖惩合计" value={`${fixed(s.netBefore, 0)} → ${fixed(s.netAfter, 0)}`} hint="元" />
      </div>
      <p className={css.note}>
        {result.input === 'sample' ? '输入是样例城市（20 个站点，两个版本各按自己的城市适配）；不是真实数据。' : result.input === 'warehouse' ? `输入是当前数据源：${result.runs.from.label}；${describeDataSource('warehouse', result.runs.from.label).note}。` : '输入是调用方给的数据。'}
        两个版本各跑一遍引擎，下表是同一站点前后的结果。
      </p>
      <Chips
        label="站点范围" value={all ? 'all' : 'changed'} onPick={value => { setAll(value === 'all') }}
        options={[{ value: 'changed', label: `有变化 ${result.impact.stations.filter(x => x.totalDelta || x.gradeChanged || x.netDelta).length}` }, { value: 'all', label: `全部 ${s.stations}` }]}
      />
      {rows.length === 0 ? <p className={common.empty}>在这批输入上，两个版本的总分、评级和奖金完全一样。</p> : (
        <div className={css.scroll}>
          <table className={css.table}>
            <thead>
              <tr><th>站点</th><th className={css.num}>总分 前</th><th className={css.num}>后</th><th className={css.num}>变化</th><th>评级 前 → 后</th><th className={css.num}>净奖惩 前</th><th className={css.num}>后</th><th className={css.num}>变化</th></tr>
            </thead>
            <tbody>
              {rows.map(x => (
                <tr key={x.station}>
                  <td>{x.name}</td>
                  <td className={css.num}>{fixed(x.before?.total ?? null)}</td>
                  <td className={css.num}>{fixed(x.after?.total ?? null)}</td>
                  <td className={`${css.num} ${tone(x.totalDelta) ?? ''}`}>{signed(x.totalDelta, 3)}</td>
                  <td>{x.gradeChanged ? <Tag tone="warning">{x.before?.grade ?? '—'} → {x.after?.grade ?? '—'}</Tag> : (x.after?.grade ?? '—')}</td>
                  <td className={css.num}>{fixed(x.before?.net ?? null)}</td>
                  <td className={css.num}>{fixed(x.after?.net ?? null)}</td>
                  <td className={`${css.num} ${tone(x.netDelta) ?? ''}`}>{signed(x.netDelta)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function Differences({ result }: { result: VersionComparison }) {
  const { counts, objects, truncated } = result.diff
  return (
    <div className={common.stack}>
      <p className={css.note}>改动 {counts.changed} · 新增 {counts.added} · 删除 {counts.removed} · 未变 {counts.unchanged}。不比较来源引用、疑点、用例和变更日志；覆盖规则的有效期随月份变化，不算差异。</p>
      {objects.length === 0 ? <p className={common.empty}>两个版本的对象完全一样。</p> : null}
      {objects.map(o => (
        <div key={`${o.kind}:${o.id}`} className={css.object}>
          <div className={css.objectHead}>
            <span className={css.name}>{o.name}</span>
            <Tag tone={CHANGE[o.change]?.tone ?? 'outline'}>{CHANGE[o.change]?.label ?? o.change}</Tag>
            <Tag>{KIND[o.kind] ?? o.kind}</Tag>
            <code className={common.mono}>{o.id}</code>
          </div>
          {(o.fields ?? []).map(f => (
            <div key={f.path} className={css.fieldRow}>
              <code className={`${common.mono} ${css.cell}`}>{f.path}</code>
              <span className={css.cell}>{f.change === 'added' ? '—' : show(f.from)}</span>
              <span className={css.cell}>{f.change === 'removed' ? '—' : show(f.to)}</span>
            </div>
          ))}
          {o.fieldCount && o.fieldCount > (o.fields?.length ?? 0) ? <span className={css.label}>还有 {o.fieldCount - (o.fields?.length ?? 0)} 处字段未列出</span> : null}
        </div>
      ))}
      {truncated ? <p className={common.empty}>对象很多，只列出前 {objects.length} 个。</p> : null}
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
  const to = versions.find(v => v.versionId === selected)
  const [pickedFrom, setPickedFrom] = useState('')
  const [pickedTo, setPickedTo] = useState('')
  const [part, setPart] = useState<Part>('impact')
  const toId = pickedTo || to?.versionId || ''
  const target = versions.find(v => v.versionId === toId)
  const fromId = pickedFrom || (target ? defaultFrom(versions, target)?.versionId : undefined) || ''
  const ready = fromId !== '' && toId !== '' && fromId !== toId
  const result = useCached<VersionComparison>(ready ? `compare:${fromId}:${toId}` : null, () => libraryRemote().compare(fromId, toId, undefined))

  if (list.loading) return <p className={common.empty}>正在读取版本…</p>
  if (versions.length < 2) return <p className={common.empty}>版本对比至少需要两个版本；现在只有 {versions.length} 个。</p>
  return (
    <div className={css.view}>
      <div className={css.pickers}>
        <label className={css.field}>
          <span className={css.label}>从（之前）</span>
          <select className={css.select} value={fromId} onChange={event => { setPickedFrom(event.target.value) }} aria-label="对比的起点版本">
            {versions.map(v => <option key={v.versionId} value={v.versionId}>{nameOf(v)}</option>)}
          </select>
        </label>
        <span className={css.arrow} aria-hidden>→</span>
        <label className={css.field}>
          <span className={css.label}>到（之后）</span>
          <select className={css.select} value={toId} onChange={event => { setPickedTo(event.target.value) }} aria-label="对比的终点版本">
            {versions.map(v => <option key={v.versionId} value={v.versionId}>{nameOf(v)}</option>)}
          </select>
        </label>
        {result.data ? <Tag tone="outline">{result.data.sameCity ? '同一城市的两个月份' : '两个城市'}</Tag> : null}
      </div>
      {!ready ? <p className={common.empty}>请选两个不同的版本。</p> : null}
      {ready && result.loading ? <p className={common.empty}>正在用两个版本各算一遍…</p> : null}
      {ready && result.error ? <p className={common.error}>对比失败：{result.error.message}</p> : null}
      {ready && result.data ? (
        <>
          <Chips
            label="对比内容" value={part} onPick={setPart}
            options={[{ value: 'impact', label: `引擎影响 · ${result.data.impact.summary.totalChanged} 站点总分变化` }, { value: 'diff', label: `方案差异 · ${result.data.diff.counts.changed + result.data.diff.counts.added + result.data.diff.counts.removed} 个对象` }]}
          />
          {part === 'impact' ? <Impact result={result.data} /> : <Differences result={result.data} />}
        </>
      ) : null}
    </div>
  )
}
