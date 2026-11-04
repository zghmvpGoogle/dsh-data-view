/**
 * 数据源 page: external PostgreSQL connections. Analysis reads only the primary
 * one. Passwords are typed into the form and sent to the Remote; they are never
 * written to storage, attributes, or the console.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button, IconPlusOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { NS } from '../locales.ts'
import { Badge, EmptyState, IdText } from '../library/common/ui.tsx'
import type { DataSourceStatus, DataSourceTable } from '@dsa/library-host/src/types.ts'
import { openMappingsPage } from '../library/measures/ask.ts'
import { libraryRemote } from '../remote.ts'
import {
  becomePrimaryHint, blankForm, canEdit, formFromEntry, mappingChoices, mappingProgress, messageOf, orderedSources, primarySummary,
  removeConfirm, removeState, rowsText, sourceDisplay, switchConfirm, testResultText, toDataSourceInput, validateForm,
  type DataSourceEntry, type DataSourceForm, type DataSourceInput, type DataSourceList, type FormField,
} from './model.ts'
import css from './DataSourcesPage.module.css'

/** Props of the data-source page. */
export type DataSourcesPageProps = PropsRuntime<'main'> & PropsLocale<typeof NS>

type Editor = { kind: 'closed' } | { kind: 'add' } | { kind: 'edit'; id: string }
type Confirm = { id: string; kind: 'primary' | 'remove' }
interface TestInfo { ok: boolean; text: string }
interface TableInfo { open: boolean; error: string; tables: DataSourceTable[] | null }

const CONNECTION_FIELDS = new Set<keyof DataSourceForm>(['host', 'port', 'database', 'user', 'password', 'schema', 'ssl', 'clearPassword'])

/**
 * Render the data-source page.
 * @param props - locale.
 * @returns the page.
 */
export function DataSourcesPage({ t }: DataSourcesPageProps) {
  const [list, setList] = useState<DataSourceList | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [editor, setEditor] = useState<Editor>({ kind: 'closed' })
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [cardError, setCardError] = useState<Record<string, string>>({})
  const [tests, setTests] = useState<Record<string, TestInfo>>({})
  const [tables, setTables] = useState<Record<string, TableInfo>>({})
  const [status, setStatus] = useState<DataSourceStatus | null>(null)
  const busyRef = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const refresh = useCallback(async () => {
    const next = await libraryRemote().dataSources()
    if (!mounted.current) return next
    setList(next)
    setLoadError('')
    return next
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    libraryRemote().dataSources().then(
      next => {
        if (cancelled) return
        setList(next)
        setLoadError('')
        setLoading(false)
      },
      (error: unknown) => {
        if (cancelled) return
        setLoadError(messageOf(error))
        setLoading(false)
      },
    )
    return () => { cancelled = true }
  }, [])

  // the primary source's mapping progress (F1.3), read again whenever the list changes
  useEffect(() => {
    let cancelled = false
    libraryRemote().dataSource().then(next => { if (!cancelled) setStatus(next) }, () => { if (!cancelled) setStatus(null) })
    return () => { cancelled = true }
  }, [list])

  useEffect(() => {
    if (editor.kind === 'edit' && list && !list.sources.some(source => source.id === editor.id)) setEditor({ kind: 'closed' })
  }, [editor, list])

  const run = useCallback(async (key: string, task: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(key)
    try { await task() } finally {
      busyRef.current = false
      if (mounted.current) setBusy(null)
    }
  }, [])

  const locked = busy !== null
  const sources = list?.sources ?? []
  const editing = editor.kind === 'edit' ? sources.find(source => source.id === editor.id) : undefined

  const openAdd = () => { setConfirm(null); setEditor({ kind: 'add' }) }
  const closeEditor = () => { setEditor({ kind: 'closed' }) }

  const forgetCard = (id: string) => {
    setCardError(current => ({ ...current, [id]: '' }))
  }

  return (
    <div className={css.page}>
      <div className={css.pageScroll}>
        <div className={css.pageContent}>
          <header className={css.header}>
            <div className={css.heading}>
              <h1 className={css.title}>{t('datasources.title')}</h1>
              <div className={css.tools}>
                <Button size="sm" variant="outline" onClick={() => { void run('reload', async () => { try { await refresh() } catch (error) { setLoadError(messageOf(error)) } }) }} disabled={locked || (loading && list === null)} aria-label={t('datasources.refresh')} icon={<IconRefreshOutlineRegular size={16} />}>
                  {t('datasources.refresh')}
                </Button>
                {editor.kind !== 'add' && sources.length > 0 ? (
                  <Button size="sm" variant="primary" onClick={openAdd} disabled={locked} icon={<IconPlusOutlineRegular size={16} />}>
                    {t('datasources.add')}
                  </Button>
                ) : null}
              </div>
            </div>
            <p className={css.subtitle}>{t('datasources.subtitle')}</p>
          </header>

          {list && !list.credentials ? <p className={css.note} role="note">{t('datasources.credentialsOff')}</p> : null}
          {loadError ? <p className={css.error} role="alert">{t('datasources.loadFailed')}：{loadError}</p> : null}
          {loadError && list === null ? <div className={css.tools}><Button size="sm" variant="outline" onClick={() => { void run('reload', async () => { try { await refresh() } catch (error) { setLoadError(messageOf(error)) } }) }} disabled={locked}>{t('datasources.retry')}</Button></div> : null}

          {loading && list === null ? <p className={css.status} role="status">{t('datasources.loading')}</p> : null}

          {list && sources.length > 0 ? <p className={css.summary} aria-live="polite">{primarySummary(list)}</p> : null}

          {editor.kind === 'add' && list ? (
            <div className={css.formBlock}>
              <SourceForm
                t={t}
                mode="add"
                initial={blankForm()}
                savedPassword={false}
                credentials={list.credentials}
                mappingFiles={list.mappingFiles}
                sources={sources}
                locked={locked}
                busy={busy}
                run={run}
                reload={refresh}
                onCancel={closeEditor}
                onSaved={async () => {
                  try { await refresh() } catch (error) { setLoadError(messageOf(error)) }
                  setEditor({ kind: 'closed' })
                }}
              />
            </div>
          ) : null}

          {list && sources.length === 0 && editor.kind !== 'add' ? (
            <EmptyState action={<Button size="sm" variant="primary" onClick={openAdd} disabled={locked} icon={<IconPlusOutlineRegular size={16} />}>{t('datasources.add')}</Button>}>
              {t('datasources.empty')}
            </EmptyState>
          ) : null}

          {sources.length > 0 ? (
            <ul className={css.list}>
              {orderedSources(sources).map(entry => (
                <li key={entry.id} className={clsx(css.card, entry.primary && css.cardPrimary)}>
                  {editing?.id === entry.id && list ? (
                    <SourceForm
                      t={t}
                      mode="edit"
                      initial={formFromEntry(entry)}
                      savedPassword={entry.password}
                      credentials={list.credentials}
                      mappingFiles={list.mappingFiles}
                      sources={sources}
                      locked={locked}
                      busy={busy}
                      run={run}
                      reload={refresh}
                      onCancel={closeEditor}
                      onSaved={async () => {
                        try { await refresh() } catch (error) { setLoadError(messageOf(error)) }
                        setEditor({ kind: 'closed' })
                      }}
                    />
                  ) : (
                    <SourceCard
                      t={t}
                      entry={entry}
                      progress={entry.primary ? mappingProgress(status?.kind === 'warehouse' ? status.mappings : null) : null}
                      locked={locked}
                      busy={busy}
                      confirm={confirm !== null && confirm.id === entry.id ? confirm.kind : null}
                      error={cardError[entry.id] ?? ''}
                      test={tests[entry.id]}
                      tables={tables[entry.id]}
                      others={sources}
                      onConfirm={kind => { setConfirm({ id: entry.id, kind }) }}
                      onCancelConfirm={() => { setConfirm(null) }}
                      onEdit={() => { setConfirm(null); setEditor({ kind: 'edit', id: entry.id }) }}
                      onSetPrimary={() => {
                        forgetCard(entry.id)
                        void run(`primary:${entry.id}`, async () => {
                          try {
                            await libraryRemote().setPrimaryDataSource(entry.id)
                            await refresh()
                            setConfirm(null)
                          } catch (error) { setCardError(current => ({ ...current, [entry.id]: messageOf(error) })) }
                        })
                      }}
                      onRemove={() => {
                        forgetCard(entry.id)
                        void run(`remove:${entry.id}`, async () => {
                          try {
                            await libraryRemote().removeDataSource(entry.id)
                            await refresh()
                            setConfirm(null)
                          } catch (error) { setCardError(current => ({ ...current, [entry.id]: messageOf(error) })) }
                        })
                      }}
                      onTest={() => {
                        forgetCard(entry.id)
                        void run(`test:${entry.id}`, async () => {
                          try {
                            const result = await libraryRemote().testDataSource(entry.id)
                            setTests(current => ({ ...current, [entry.id]: { ok: result.ok, text: testResultText(result) } }))
                            await refresh()
                          } catch (error) { setCardError(current => ({ ...current, [entry.id]: messageOf(error) })) }
                        })
                      }}
                      onBrowse={() => {
                        const current = tables[entry.id]
                        if (current?.open) {
                          setTables(prev => ({ ...prev, [entry.id]: { ...current, open: false } }))
                          return
                        }
                        if (current?.tables) {
                          setTables(prev => ({ ...prev, [entry.id]: { ...current, open: true, error: '' } }))
                          return
                        }
                        forgetCard(entry.id)
                        void run(`tables:${entry.id}`, async () => {
                          try {
                            const rows = await libraryRemote().dataSourceTables(entry.id)
                            setTables(prev => ({ ...prev, [entry.id]: { open: true, error: '', tables: rows } }))
                            try { await refresh() } catch (error) { setCardError(current => ({ ...current, [entry.id]: messageOf(error) })) }
                          } catch (error) {
                            setTables(prev => ({ ...prev, [entry.id]: { open: true, error: messageOf(error), tables: null } }))
                          }
                        })
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function SourceCard({ t, entry, progress, locked, busy, confirm, error, test, tables, others, onConfirm, onCancelConfirm, onEdit, onSetPrimary, onRemove, onTest, onBrowse }: {
  t: DataSourcesPageProps['t']
  entry: DataSourceEntry
  progress: ReturnType<typeof mappingProgress>
  locked: boolean
  busy: string | null
  confirm: 'primary' | 'remove' | null
  error: string
  test: TestInfo | undefined
  tables: TableInfo | undefined
  others: readonly DataSourceEntry[]
  onConfirm: (kind: 'primary' | 'remove') => void
  onCancelConfirm: () => void
  onEdit: () => void
  onSetPrimary: () => void
  onRemove: () => void
  onTest: () => void
  onBrowse: () => void
}) {
  const display = sourceDisplay(entry)
  const remove = removeState(entry, others)
  const editable = canEdit(entry)
  const facts: { label: string; value: string; title?: string; id?: boolean }[] = [
    { label: t('datasources.fact.driver'), value: display.driver },
    { label: t('datasources.fact.address'), value: display.address },
    { label: t('datasources.fact.user'), value: display.user },
    { label: t('datasources.fact.schema'), value: display.schema },
    { label: t('datasources.fact.ssl'), value: display.ssl },
    // a file path is an identifier, not prose (ui-guidelines 6.2; F2.7)
    { label: t('datasources.fact.mappings'), value: display.mappings, id: entry.mappings.trim() !== '' },
    { label: t('datasources.fact.password'), value: display.password },
    { label: t('datasources.fact.origin'), value: display.origin, title: display.originNote },
  ]
  const testing = busy === `test:${entry.id}`
  const browsing = busy === `tables:${entry.id}`
  const switching = busy === `primary:${entry.id}`
  const removing = busy === `remove:${entry.id}`
  const tablesOpen = tables?.open === true
  return (
    <>
      <div className={css.cardHead}>
        <h2 className={css.cardTitle}>{entry.label}</h2>
        {entry.primary ? <Badge tone="ok">{t('datasources.primaryBadge')}</Badge> : null}
      </div>
      <dl className={css.facts}>
        {facts.map(fact => (
          <div key={fact.label} className={css.fact}>
            <dt className={css.factLabel}>{fact.label}</dt>
            <dd className={css.factValue} {...(fact.title ? { title: fact.title } : {})}>{fact.id ? <IdText value={fact.value} label={fact.label} /> : fact.value}</dd>
          </div>
        ))}
      </dl>
      {entry.origin === 'env' ? <p className={css.envNote}>{display.originNote}</p> : null}
      {progress ? (
        <p className={css.envNote} data-mapping-progress>
          映射进度：{progress.text}
          {progress.needsWork ? <> <Button size="sm" variant="outline" onClick={() => { try { openMappingsPage() } catch { /* the library page is not loaded */ } }}>去建映射</Button></> : null}
        </p>
      ) : null}
      {confirm === 'primary' ? (
        <div className={css.confirm} role="group" aria-label={t('datasources.confirmSwitch')}>
          <p className={css.confirmText}>{switchConfirm(entry.label)}</p>
          <div className={css.confirmActions}>
            <Button size="sm" variant="primary" onClick={onSetPrimary} disabled={locked}>{switching ? t('datasources.switching') : t('datasources.confirmSwitch')}</Button>
            <Button size="sm" variant="outline" onClick={onCancelConfirm} disabled={locked}>{t('datasources.cancel')}</Button>
          </div>
        </div>
      ) : null}
      {confirm === 'remove' ? (
        <div className={css.confirm} role="group" aria-label={t('datasources.confirmRemove')}>
          <p className={css.confirmText}>{removeConfirm(entry, others)}</p>
          <div className={css.confirmActions}>
            <Button size="sm" variant="primary" onClick={onRemove} disabled={locked}>{removing ? t('datasources.removing') : t('datasources.confirmRemove')}</Button>
            <Button size="sm" variant="outline" onClick={onCancelConfirm} disabled={locked}>{t('datasources.cancel')}</Button>
          </div>
        </div>
      ) : null}
      {confirm === null ? (
        <div className={css.actions}>
          <Button
            size="sm"
            variant="outline"
            onClick={() => { onConfirm('primary') }}
            disabled={entry.primary || locked}
            title={entry.primary ? t('datasources.alreadyPrimary') : t('datasources.setPrimary')}
            aria-label={entry.primary ? `「${entry.label}」${t('datasources.alreadyPrimary')}` : `${t('datasources.setPrimary')}「${entry.label}」`}
          >
            {t('datasources.setPrimary')}
          </Button>
          <Button size="sm" variant="outline" onClick={onTest} disabled={locked} aria-label={`${t('datasources.test')}「${entry.label}」`}>
            {testing ? t('datasources.testing') : t('datasources.test')}
          </Button>
          <Button size="sm" variant="outline" onClick={onBrowse} disabled={locked} aria-expanded={tablesOpen} aria-label={`${tablesOpen ? t('datasources.hideTables') : t('datasources.browse')}「${entry.label}」`}>
            {browsing ? t('datasources.loadingTables') : tablesOpen ? t('datasources.hideTables') : t('datasources.browse')}
          </Button>
          {editable ? (
            <Button size="sm" variant="outline" onClick={onEdit} disabled={locked} aria-label={`${t('datasources.edit')}「${entry.label}」`}>
              {t('datasources.edit')}
            </Button>
          ) : null}
          {editable ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => { onConfirm('remove') }}
              disabled={!remove.allowed || locked}
              title={remove.allowed ? t('datasources.remove') : remove.reason}
              aria-label={remove.allowed ? `${t('datasources.remove')}「${entry.label}」` : remove.reason}
            >
              {t('datasources.remove')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {confirm === null && editable && !remove.allowed ? <p className={css.hint}>{remove.reason}</p> : null}
      {error ? <p className={css.error} role="alert">{error}</p> : null}
      {test ? <p className={test.ok ? css.ok : css.error} role={test.ok ? 'status' : 'alert'}>{test.text}</p> : null}
      {tablesOpen ? <TableBrowser t={t} info={tables} /> : null}
    </>
  )
}

function TableBrowser({ t, info }: { t: DataSourcesPageProps['t']; info: TableInfo | undefined }) {
  if (!info) return null
  if (info.error) return <p className={css.error} role="alert">{info.error}</p>
  if (!info.tables) return <p className={css.status} role="status">{t('datasources.loadingTables')}</p>
  if (info.tables.length === 0) return <p className={css.status}>{t('datasources.noTables')}</p>
  return (
    <ul className={css.tables} aria-label={t('datasources.browse')}>
      {info.tables.map((table, index) => (
        <li key={`${table.name}:${index}`} className={css.table}>
          <details>
            <summary className={css.tableSummary}>
              <span className={css.tableName}>{table.name}</span>
              <span className={css.tableRows}>{rowsText(table)}</span>
            </summary>
            {table.columns.length === 0 ? <p className={css.hint}>{t('datasources.noColumns')}</p> : (
              <ul className={css.columns} aria-label={t('datasources.columns')}>
                {table.columns.map((column, index) => (
                  <li key={`${column.name}:${index}`} className={css.column}>
                    <span className={css.columnName}>{column.name}</span>
                    <span className={css.columnType}>{column.type ?? t('datasources.unknownType')}</span>
                  </li>
                ))}
              </ul>
            )}
          </details>
        </li>
      ))}
    </ul>
  )
}

function SourceForm({ t, mode, initial, savedPassword, credentials, mappingFiles, sources, locked, busy, run, reload, onCancel, onSaved }: {
  t: DataSourcesPageProps['t']
  mode: 'add' | 'edit'
  initial: DataSourceForm
  savedPassword: boolean
  credentials: boolean
  mappingFiles: readonly string[]
  sources: readonly DataSourceEntry[]
  locked: boolean
  busy: string | null
  run: (key: string, task: () => Promise<void>) => Promise<void>
  reload: () => Promise<DataSourceList>
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const [form, setForm] = useState(initial)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FormField, string>>>({})
  const [formError, setFormError] = useState('')
  const [testText, setTestText] = useState<TestInfo | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => { nameRef.current?.focus() }, [])

  const update = <K extends keyof DataSourceForm>(key: K, value: DataSourceForm[K]) => {
    setForm(current => {
      const next = { ...current, [key]: value }
      if (key === 'password' && value !== '') next.clearPassword = false
      if (key === 'clearPassword' && value === true) next.password = ''
      return next
    })
    setFieldErrors(current => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key as FormField]
      return next
    })
    setFormError('')
    if (CONNECTION_FIELDS.has(key)) setTestText(null)
  }

  const creating = mode === 'add'
  const choices = mappingChoices(mappingFiles, form.mappings, creating)
  const mappingValue = choices.includes(form.mappings) ? form.mappings : (choices[0] ?? '')
  const hint = becomePrimaryHint(sources, mode === 'edit')
  const showClear = mode === 'edit' && savedPassword && credentials
  const title = mode === 'edit' ? t('datasources.formEdit', { name: initial.label }) : t('datasources.add')

  const submit = (input: DataSourceInput) => {
    void run('save', async () => {
      try {
        await libraryRemote().saveDataSource(input)
        await onSaved()
      } catch (error) { setFormError(messageOf(error)) }
    })
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (locked) return
    const errors = validateForm(form, sources)
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      setFormError(t('datasources.fixFields'))
      return
    }
    if (!credentials && (form.password !== '' || form.clearPassword)) {
      setFormError(t('datasources.credentialsOff'))
      return
    }
    setFormError('')
    submit(toDataSourceInput(form))
  }

  const onTest = () => {
    if (locked) return
    const errors = validateForm(form)
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      setFormError(t('datasources.fixFields'))
      return
    }
    setFormError('')
    void run('form-test', async () => {
      try {
        const result = await libraryRemote().testDataSource(toDataSourceInput(form))
        setTestText({ ok: result.ok, text: testResultText(result) })
        await reload()
      } catch (error) { setFormError(messageOf(error)) }
    })
  }

  return (
    <form className={css.form} aria-label={title} autoComplete="off" onSubmit={onSubmit} onKeyDown={event => { if (event.key === 'Escape' && !locked) { event.stopPropagation(); onCancel() } }}>
      <h2 className={css.formTitle}>{title}</h2>
      <p className={css.hint}>{t('datasources.readonlyHint')}</p>
      {hint ? <p className={css.hint} role="note">{hint}</p> : null}
      <div className={css.grid}>
        <Field label={t('datasources.field.label')} error={fieldErrors.label}>
          {field => (
            <input ref={nameRef} className={css.input} value={form.label} disabled={locked} maxLength={60} aria-required="true" onChange={event => { update('label', event.target.value) }} {...controlProps(field)} />
          )}
        </Field>
        <Field label={t('datasources.field.host')} error={fieldErrors.host}>
          {field => (
            <input className={css.input} value={form.host} disabled={locked} maxLength={200} autoCapitalize="off" spellCheck={false} aria-required="true" onChange={event => { update('host', event.target.value) }} {...controlProps(field)} />
          )}
        </Field>
        <Field label={t('datasources.field.port')} error={fieldErrors.port} hint={t('datasources.portHint')}>
          {field => (
            <input className={css.input} value={form.port} disabled={locked} inputMode="numeric" maxLength={5} aria-required="true" onChange={event => { update('port', event.target.value) }} {...controlProps(field)} />
          )}
        </Field>
        <Field label={t('datasources.field.database')} error={fieldErrors.database}>
          {field => (
            <input className={css.input} value={form.database} disabled={locked} maxLength={63} spellCheck={false} aria-required="true" onChange={event => { update('database', event.target.value) }} {...controlProps(field)} />
          )}
        </Field>
        <Field label={t('datasources.field.user')} error={fieldErrors.user}>
          {field => (
            <input className={css.input} value={form.user} disabled={locked} maxLength={63} spellCheck={false} autoCapitalize="off" aria-required="true" onChange={event => { update('user', event.target.value) }} {...controlProps(field)} />
          )}
        </Field>
        <Field label={t('datasources.field.password')} hint={!credentials ? t('datasources.passwordEphemeral') : undefined}>
          {field => (
            <input className={css.input} type="password" value={form.password} disabled={locked} autoComplete="new-password" spellCheck={false} placeholder={savedPassword ? t('datasources.passwordPlaceholder') : t('datasources.passwordOptional')} onChange={event => { update('password', event.target.value) }} {...controlProps(field)} />
          )}
        </Field>
        {showClear ? (
          <div className={css.span}>
            <label className={css.check}>
              <input type="checkbox" checked={form.clearPassword} disabled={locked} onChange={event => { update('clearPassword', event.target.checked) }} />
              <span>{t('datasources.clearPassword')}</span>
            </label>
          </div>
        ) : null}
        <Field label={t('datasources.field.schema')} error={fieldErrors.schema} hint={t('datasources.schemaHint')}>
          {field => (
            <input className={css.input} value={form.schema} disabled={locked} maxLength={63} spellCheck={false} onChange={event => { update('schema', event.target.value) }} {...controlProps(field)} />
          )}
        </Field>
        <Field label={t('datasources.field.ssl')} error={fieldErrors.ssl}>
          {field => (
            <select className={css.select} value={form.ssl} disabled={locked} onChange={event => { update('ssl', event.target.value === 'require' || event.target.value === 'verify-full' ? event.target.value : 'disable') }} {...controlProps(field)}>
              <option value="disable">{t('datasources.ssl.disable')}</option>
              <option value="require">{t('datasources.ssl.require')}</option>
              <option value="verify-full">{t('datasources.ssl.verifyFull')}</option>
            </select>
          )}
        </Field>
        <div className={css.span}>
          <Field label={t('datasources.field.mappings')} error={fieldErrors.mappings}>
            {field => (
              <select className={css.select} value={mappingValue} disabled={locked} onChange={event => { update('mappings', event.target.value) }} {...controlProps(field)}>
                {choices.map(file => <option key={file || 'new'} value={file}>{file === '' ? t('datasources.mappingsOwn') : file}</option>)}
              </select>
            )}
          </Field>
        </div>
      </div>
      {formError ? <p className={css.error} role="alert">{formError}</p> : null}
      {testText ? <p className={testText.ok ? css.ok : css.error} role={testText.ok ? 'status' : 'alert'}>{testText.text}</p> : null}
      <div className={css.formActions}>
        <Button size="sm" variant="outline" type="button" onClick={onTest} disabled={locked} aria-label={t('datasources.test')}>
          {busy === 'form-test' ? t('datasources.testing') : t('datasources.test')}
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={locked}>{busy === 'save' ? t('datasources.saving') : t('datasources.save')}</Button>
        <Button size="sm" variant="outline" type="button" onClick={onCancel} disabled={locked}>{t('datasources.cancel')}</Button>
      </div>
    </form>
  )
}

function Field({ label, error, hint, children }: {
  label: string
  error?: string | undefined
  hint?: string | undefined
  children: (field: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode
}) {
  const id = useId()
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const describedBy = [error ? errorId : '', hint ? hintId : ''].filter(Boolean).join(' ')
  return (
    <div className={css.field}>
      <label htmlFor={id}>{label}</label>
      {children({ id, describedBy: describedBy || undefined, invalid: Boolean(error) })}
      {hint ? <p id={hintId} className={css.hint}>{hint}</p> : null}
      {error ? <p id={errorId} className={css.fieldError} role="alert">{error}</p> : null}
    </div>
  )
}

function controlProps(field: { id: string; describedBy: string | undefined; invalid: boolean }) {
  return {
    id: field.id,
    ...(field.describedBy ? { 'aria-describedby': field.describedBy } : {}),
    ...(field.invalid ? { 'aria-invalid': true as const } : {}),
  }
}
