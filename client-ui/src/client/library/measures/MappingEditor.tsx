/**
 * 度量与映射 editor: station list at the top, one measure form in the expanded row.
 * Trial and save go to the primary database. A failed trial can still be saved;
 * the host retries and refuses, and the refusal is shown as-is.
 */
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { libraryRemote, type DataSourceTable, type MappingEntry, type MappingTrialView } from '../../remote.ts'
import { EmptyState, IdText } from '../common/ui.tsx'
import { useCached } from '../data/cache.ts'
import type { MeasureModel } from '../data/model.ts'
import { askAssistant, openDataSources, refreshMappingViews } from './ask.ts'
import {
  AGGREGATE_MODES, applyTable, assembleValue, columnOptions, existingMapping, fillBlanks, guessColumns,
  busyReason, initialMeasureFields, mappingFileText, measureAskText, measureDraft, measureDraftError, messageText,
  parseValue, stationAskText, stationDraft, stationDraftError, stationHeadline, tableOptions, trialDisplay,
  type AggregateMode, type MeasureFields, type TimeKind,
} from './editor.ts'
import css from './measures.module.css'
import { errorText, errorTitle } from '../../parts/error-text.ts'

/** What the page knows about the primary database and the station list. */
export interface MappingPageInfo {
  sourceLoading: boolean
  mappingsLoading: boolean
  connected: boolean
  database: string
  file: string
  synthetic: boolean
  sourceId: string
  versionId: string
  city: string
  period: string
  sourceError: string
  stationSql: string
  stationNote: string
  stationPresent: boolean
}

const MappingPageContext = createContext<MappingPageInfo | null>(null)

const NO_COLUMNS: readonly string[] = []

/**
 * Provide the primary-database facts to the station block and every expanded measure.
 * @param props.value - facts for this render.
 * @param props.children - the measures view.
 * @returns the provider.
 */
export function MappingPageProvider({ value, children }: { value: MappingPageInfo; children: ReactNode }) {
  return <MappingPageContext.Provider value={value}>{children}</MappingPageContext.Provider>
}

function useMappingPage(): MappingPageInfo | null {
  return useContext(MappingPageContext)
}

function isMode(value: string): value is AggregateMode {
  return AGGREGATE_MODES.some(mode => mode.id === value)
}

function useTables(sourceId: string) {
  const load = useCallback(() => libraryRemote().dataSourceTables(sourceId), [sourceId])
  return useCached<DataSourceTable[]>(sourceId ? `tables:${sourceId}` : null, load)
}

/**
 * No primary database, or the station-list block. Rendered once above the measure list.
 * @returns the block, or a loading line.
 */
export function MappingChrome() {
  const info = useMappingPage()
  if (!info) return null
  if (info.sourceLoading && !info.connected) return <p className={css.hint}>正在读取主数据库…</p>
  if (!info.connected) return <NoDatabase error={info.sourceError} />
  return (
    <>
      {info.synthetic ? <p className={css.notice}>合成数据：试算通过只说明在这个库上能取到数。</p> : null}
      {info.mappingsLoading ? <p className={css.hint}>正在读取映射…</p> : <StationSection info={info} />}
    </>
  )
}

function NoDatabase({ error }: { error: string }) {
  const [navError, setNavError] = useState('')
  return (
    <EmptyState action={(
      <Button size="sm" variant="primary" type="button" onClick={() => {
        setNavError('')
        try { openDataSources() } catch (caught) { setNavError(messageText(caught)) }
      }}>去数据源页面</Button>
    )}>
      <p className={css.prose}>还没有主数据库：先在数据源页面接一个数据库</p>
      {error ? <p className={css.prose}>{error}</p> : null}
      {navError ? <p className={css.problem} role="alert">{navError}</p> : null}
    </EmptyState>
  )
}

function StationSection({ info }: { info: MappingPageInfo }) {
  const [open, setOpen] = useState(() => !info.stationPresent)
  return (
    <section className={css.station} aria-label="站点映射">
      <button type="button" className={css.summary} aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        <span className={css.chevron} aria-hidden />
        <span>{stationHeadline(info.stationPresent, info.database)}</span>
      </button>
      <p className={css.filePath}>{info.file.trim() ? <>映射文件 <IdText value={info.file} label="映射文件" /></> : mappingFileText(info.file)}</p>
      {open ? (
        <>
          {info.stationPresent ? null : <p className={css.prose}>先建站点映射，度量才能试算</p>}
          <StationForm info={info} />
        </>
      ) : null}
    </section>
  )
}

function StationForm({ info }: { info: MappingPageInfo }) {
  const [sql, setSql] = useState(info.stationSql)
  const [note, setNote] = useState(info.stationNote)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [trial, setTrial] = useState<MappingTrialView | null>(null)
  const [confirming, setConfirming] = useState(false)
  const locked = busy !== ''

  function editSql(value: string) {
    setSql(value)
    setError('')
    setSaved('')
  }

  async function onTrial() {
    const problem = stationDraftError(sql)
    if (problem || !info.versionId) {
      setError(problem || '还没有选中方案')
      return
    }
    setBusy('trial')
    setError('')
    setSaved('')
    try {
      setTrial(await libraryRemote().mappingTrial(info.versionId, 'station', stationDraft(sql, note)))
    } catch (caught) {
      setError(messageText(caught))
    } finally {
      setBusy('')
    }
  }

  async function onSave() {
    const problem = stationDraftError(sql)
    if (problem || !info.versionId) {
      setError(problem || '还没有选中方案')
      return
    }
    setBusy('save')
    setError('')
    setSaved('')
    try {
      const result = await libraryRemote().saveMapping(info.versionId, 'station', stationDraft(sql, note))
      setTrial(result.trial)
      setSaved('已保存，记为已验证（试算通过）')
      refreshMappingViews()
    } catch (caught) {
      setError(messageText(caught))
    } finally {
      setBusy('')
    }
  }

  async function onRemove() {
    setBusy('remove')
    setError('')
    setSaved('')
    try {
      await libraryRemote().removeMapping('station', 'entity')
      setTrial(null)
      setConfirming(false)
      setSaved('已删除映射')
      refreshMappingViews()
    } catch (caught) {
      setError(messageText(caught))
    } finally {
      setBusy('')
    }
  }

  async function onAsk() {
    setBusy('ask')
    setError('')
    try {
      await askAssistant(stationAskText(info.city, info.period))
    } catch (caught) {
      setError(messageText(caught))
    } finally {
      setBusy('')
    }
  }

  return (
    <div className={css.editor}>
      <label className={css.field}>
        <span className={css.fieldLabel}>站点列表查询</span>
        <textarea
          className={css.textarea}
          value={sql}
          disabled={locked}
          spellCheck={false}
          maxLength={4000}
          rows={6}
          placeholder={'select "站点ID" as key, "站点名称" as name … where … = {city}'}
          onChange={event => { editSql(event.target.value) }}
        />
        <span className={css.fieldHint}>选出本城站点。可以用 {'{city}'}、{'{from}'}、{'{to}'}。</span>
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>说明</span>
        <input className={css.input} value={note} disabled={locked} maxLength={300} onChange={event => { setNote(event.target.value) }} />
        <span className={css.fieldHint}>可空</span>
      </label>
      <ActionRow
        busy={busy}
        askLabel="让助手建"
        confirming={confirming}
        canRemove={info.stationPresent}
        removePrompt="确定删除站点映射？没有站点映射时，度量无法试算。"
        onTrial={() => { void onTrial() }}
        onSave={() => { void onSave() }}
        onAsk={() => { void onAsk() }}
        onAskRemove={() => { setConfirming(true) }}
        onCancelRemove={() => { setConfirming(false) }}
        onRemove={() => { void onRemove() }}
      />
      {error ? <p className={css.problem} role="alert">{error}</p> : null}
      {saved ? <p className={css.okLine} role="status">{saved}</p> : null}
      {trial ? <TrialPanel view={trial} /> : null}
    </div>
  )
}

/**
 * Mapping form for one expanded measure. Hidden when there is no primary database.
 * @param props.measure - the library measure.
 * @param props.entry - the saved mapping row, if the file has one.
 * @returns the form, or nothing.
 */
export function MeasureMappingEditor({ measure, entry }: { measure: MeasureModel; entry: MappingEntry | undefined }) {
  const info = useMappingPage()
  const tables = useTables(info?.connected ? info.sourceId : '')
  const existing = useMemo(
    () => existingMapping(entry, measure.mapping),
    [entry, measure.mapping],
  )
  const [fields, setFields] = useState(() => initialMeasureFields(existing, NO_COLUMNS))
  const [tableQuery, setTableQuery] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [trial, setTrial] = useState<MappingTrialView | null>(null)
  const [confirming, setConfirming] = useState(false)
  const timeName = useId()
  const dirty = useRef(false)
  const ticket = useRef(0)
  const seen = useRef('')
  const rawColumns = useMemo(() => {
    const found = tables.data?.find(item => item.name === fields.table)
    return found ? found.columns.map(column => column.name) : NO_COLUMNS
  }, [tables.data, fields.table])
  const signature = [existing.table, existing.value, existing.keyColumn, existing.dateColumn, existing.monthColumn, existing.filter, existing.note].join('\0')
  useEffect(() => {
    if (dirty.current || seen.current === signature) return
    seen.current = signature
    setFields(initialMeasureFields(existing, rawColumns))
  }, [signature, existing, rawColumns])
  useEffect(() => {
    setFields(current => fillBlanks(current, rawColumns))
  }, [rawColumns])

  if (!info?.connected) return null
  const page = info
  const locked = busy !== ''
  const names = columnOptions(rawColumns, [fields.keyColumn, fields.timeColumn, fields.value.column, fields.value.numerator, fields.value.denominator])
  const tableNames = tableOptions(tables.data?.map(item => item.name) ?? [], tableQuery, fields.table)
  const expression = assembleValue(fields.value)

  const patch = (next: MeasureFields) => {
    dirty.current = true
    ticket.current += 1
    setFields(next)
    setError('')
    setSaved('')
    setTrial(null)
  }

  const onMode = (value: string) => {
    if (!isMode(value)) return
    patch({
      ...fields,
      value: value === 'custom'
        ? { ...fields.value, mode: value, custom: fields.value.custom.trim() || assembleValue(fields.value) }
        : fields.value.mode === 'custom' && parseValue(fields.value.custom).mode === value
          ? parseValue(fields.value.custom)
          : { ...fields.value, mode: value },
    })
  }

  const onTimeKind = (kind: TimeKind) => {
    if (kind === fields.timeKind) return
    const guess = guessColumns(rawColumns)
    patch({ ...fields, timeKind: kind, timeColumn: guess.timeKind === kind ? guess.timeColumn : '' })
  }

  const onTrial = async () => {
    const problem = measureDraftError(fields)
    if (problem || !page.versionId) {
      setError(problem || '还没有选中方案')
      return
    }
    const mine = ++ticket.current
    setBusy('trial')
    setError('')
    setSaved('')
    try {
      const view = await libraryRemote().mappingTrial(page.versionId, measure.id, measureDraft(fields))
      if (mine === ticket.current) setTrial(view)
    } catch (caught) {
      if (mine === ticket.current) setError(messageText(caught))
    } finally {
      if (mine === ticket.current) setBusy('')
    }
  }

  const onSave = async () => {
    const problem = measureDraftError(fields)
    if (problem || !page.versionId) {
      setError(problem || '还没有选中方案')
      return
    }
    setBusy('save')
    setError('')
    setSaved('')
    try {
      const result = await libraryRemote().saveMapping(page.versionId, measure.id, measureDraft(fields))
      setTrial(result.trial)
      setSaved('已保存，记为已验证（试算通过）')
      refreshMappingViews()
    } catch (caught) {
      setError(messageText(caught))
    } finally {
      setBusy('')
    }
  }

  const onRemove = async () => {
    setBusy('remove')
    setError('')
    setSaved('')
    try {
      await libraryRemote().removeMapping(measure.id, 'measure')
      setTrial(null)
      setConfirming(false)
      setSaved('已删除映射')
      refreshMappingViews()
    } catch (caught) {
      setError(messageText(caught))
    } finally {
      setBusy('')
    }
  }

  const onAsk = async () => {
    setBusy('ask')
    setError('')
    try {
      await askAssistant(measureAskText(page.city, page.period, measure.name, measure.id))
    } catch (caught) {
      setError(messageText(caught))
    } finally {
      setBusy('')
    }
  }

  return (
    <section className={css.editor} aria-label="字段映射" data-mapping-editor>
      <h3 className={css.editorTitle}>映射</h3>
      {tables.loading ? <p className={css.fieldHint}>正在读取表…</p> : null}
      {tables.error ? <p className={css.problem} role="alert" title={errorTitle(tables.error)}>{errorText(tables.error)}</p> : null}
      {!page.sourceId ? <p className={css.prose}>读不到表目录。已填好的列名仍可试算。</p> : null}
      <div className={css.grid}>
        <label className={css.field}>
          <span className={css.fieldLabel}>搜索表</span>
          <input className={css.input} value={tableQuery} disabled={locked} placeholder="按表名筛选" onChange={event => { setTableQuery(event.target.value) }} />
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>表</span>
          <select
            className={css.select}
            value={fields.table}
            disabled={locked}
            aria-required="true"
            onChange={event => { patch(applyTable(fields, event.target.value, rawColumnsOf(tables.data, event.target.value))) }}
          >
            <option value="">请选择</option>
            {tableNames.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>汇总方式</span>
          <select className={css.select} value={fields.value.mode} disabled={locked} onChange={event => { onMode(event.target.value) }}>
            {AGGREGATE_MODES.map(mode => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
          </select>
        </label>
        {fields.value.mode === 'count' || fields.value.mode === 'custom' ? null : fields.value.mode === 'ratio' ? (
          <>
            <ColumnField label="分子列" value={fields.value.numerator} names={names} disabled={locked} onChange={column => { patch({ ...fields, value: { ...fields.value, numerator: column } }) }} />
            <ColumnField label="分母列" value={fields.value.denominator} names={names} disabled={locked} onChange={column => { patch({ ...fields, value: { ...fields.value, denominator: column } }) }} />
          </>
        ) : (
          <ColumnField label="取值列" value={fields.value.column} names={names} disabled={locked} onChange={column => { patch({ ...fields, value: { ...fields.value, column } }) }} />
        )}
        {fields.value.mode === 'custom' ? (
          <label className={`${css.field} ${css.span}`}>
            <span className={css.fieldLabel}>自定义表达式</span>
            <textarea
              className={css.textarea}
              value={fields.value.custom}
              disabled={locked}
              spellCheck={false}
              maxLength={500}
              rows={3}
              placeholder={'sum("推配单量")'}
              onChange={event => { patch({ ...fields, value: { ...fields.value, custom: event.target.value } }) }}
            />
          </label>
        ) : null}
        <ColumnField label="站点键列" value={fields.keyColumn} names={names} disabled={locked} onChange={column => { patch({ ...fields, keyColumn: column }) }} />
        <fieldset className={css.time}>
          <legend className={css.fieldLabel}>时间列</legend>
          <div className={css.radioRow}>
            <label><input type="radio" name={timeName} checked={fields.timeKind === 'date'} disabled={locked} onChange={() => { onTimeKind('date') }} />日期列</label>
            <label><input type="radio" name={timeName} checked={fields.timeKind === 'month'} disabled={locked} onChange={() => { onTimeKind('month') }} />月份列</label>
          </div>
          <select
            className={css.select}
            value={fields.timeColumn}
            disabled={locked}
            aria-label={fields.timeKind === 'month' ? '月份列' : '日期列'}
            onChange={event => { patch({ ...fields, timeColumn: event.target.value }) }}
          >
            <option value="">请选择</option>
            {names.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </fieldset>
        <label className={`${css.field} ${css.span}`}>
          <span className={css.fieldLabel}>过滤条件</span>
          <input
            className={css.input}
            value={fields.filter}
            disabled={locked}
            spellCheck={false}
            maxLength={1000}
            onChange={event => { patch({ ...fields, filter: event.target.value }) }}
          />
          <span className={css.fieldHint}>可空。写 SQL 条件，如 &quot;是否自提&quot; = 0</span>
        </label>
        <label className={`${css.field} ${css.span}`}>
          <span className={css.fieldLabel}>说明</span>
          <input className={css.input} value={fields.note} disabled={locked} maxLength={300} onChange={event => { patch({ ...fields, note: event.target.value }) }} />
          <span className={css.fieldHint}>可空</span>
        </label>
      </div>
      {fields.value.mode === 'custom' ? null : (
        <p className={css.expression}>{expression ? <>取值表达式：<code>{expression}</code></> : '还没拼出取值表达式'}</p>
      )}
      <ActionRow
        busy={busy}
        askLabel="让助手映射"
        confirming={confirming}
        canRemove={entry !== undefined}
        removePrompt="确定删除这条映射？删除后这个度量没有字段映射。"
        onTrial={() => { void onTrial() }}
        onSave={() => { void onSave() }}
        onAsk={() => { void onAsk() }}
        onAskRemove={() => { setConfirming(true) }}
        onCancelRemove={() => { setConfirming(false) }}
        onRemove={() => { void onRemove() }}
      />
      {error ? <p className={css.problem} role="alert">{error}</p> : null}
      {saved ? <p className={css.okLine} role="status">{saved}</p> : null}
      {trial ? <TrialPanel view={trial} /> : null}
    </section>
  )
}

function rawColumnsOf(tables: readonly DataSourceTable[] | undefined, table: string): readonly string[] {
  const found = tables?.find(item => item.name === table)
  return found ? found.columns.map(column => column.name) : NO_COLUMNS
}

function ColumnField({ label, value, names, disabled, onChange }: {
  label: string
  value: string
  names: readonly string[]
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <label className={css.field}>
      <span className={css.fieldLabel}>{label}</span>
      <select className={css.select} value={value} disabled={disabled} aria-required="true" onChange={event => { onChange(event.target.value) }}>
        <option value="">请选择</option>
        {names.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>
  )
}

function ActionRow({ busy, askLabel, confirming, canRemove, removePrompt, onTrial, onSave, onAsk, onAskRemove, onCancelRemove, onRemove }: {
  busy: string
  askLabel: string
  confirming: boolean
  canRemove: boolean
  removePrompt: string
  onTrial: () => void
  onSave: () => void
  onAsk: () => void
  onAskRemove: () => void
  onCancelRemove: () => void
  onRemove: () => void
}) {
  const locked = busy !== ''
  return (
    <div className={css.actions}>
      <Button size="sm" variant="outline" type="button" onClick={onTrial} disabled={locked}>{busy === 'trial' ? '试算中…' : '试算'}</Button>
      <Button size="sm" variant="primary" type="button" onClick={onSave} disabled={locked}>{busy === 'save' ? '保存中…' : '保存'}</Button>
      {canRemove ? (
        confirming ? (
          <div className={css.confirm} role="group" aria-label="确认删除映射">
            <p className={css.prose}>{removePrompt}</p>
            <Button size="sm" variant="outline" type="button" onClick={onRemove} disabled={locked}>{busy === 'remove' ? '删除中…' : '确认删除'}</Button>
            <Button size="sm" variant="outline" type="button" onClick={onCancelRemove} disabled={locked}>取消</Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" type="button" onClick={onAskRemove} disabled={locked}>删除映射</Button>
        )
      ) : null}
      <Button size="sm" variant="outline" type="button" onClick={onAsk} disabled={locked}>{busy === 'ask' ? '正在打开对话…' : askLabel}</Button>
      {locked ? <p className={css.prose} data-disabled-reason role="status">{busyReason(busy)}</p> : null}
    </div>
  )
}

function TrialPanel({ view }: { view: MappingTrialView }) {
  const display = trialDisplay(view)
  return (
    <div className={css.trial} role="status" aria-label="试算结果" data-mapping-trial>
      <p className={display.passed ? css.okLine : css.problem}>
        {display.headline} · <span className={css.num}>{display.coverage}</span>
        {display.syntheticNote ? ` · ${display.syntheticNote}` : ''}
      </p>
      {display.problems.map(line => <p key={line} className={css.problem}>{line}</p>)}
      {display.warnings.map(line => <p key={line} className={css.warnLine}>{line}</p>)}
      {display.missing ? <p className={css.prose}>{display.missing}</p> : null}
      {display.sample.length > 0 ? (
        <div className={css.trialWrap}>
          <table className={css.trialTable}>
            <caption className={css.srOnly}>试算样例，{display.sample.length} 行</caption>
            <thead>
              <tr>
                <th scope="col">站点</th>
                <th scope="col">名称</th>
                <th scope="col" className={css.trialNum}>值</th>
              </tr>
            </thead>
            <tbody>
              {display.sample.map((row, index) => (
                <tr key={`${row.station}\0${index}`}>
                  <td title={row.station}>{row.station}</td>
                  <td>{row.name}</td>
                  <td className={css.trialNum}>{row.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {display.sql ? (
        <details className={css.sqlDetails}>
          <summary>实际执行的查询</summary>
          <div className={css.sqlWrap}><pre className={css.sql}>{display.sql}</pre></div>
        </details>
      ) : null}
    </div>
  )
}
