/**
 * Column lineage: a table header that, when clicked, opens a popover with how the column is computed.
 * The formula's references open the next step in the same popover (a breadcrumb leads back), down to the data source:
 * a library measure's table, columns, aggregation and filter (dsaLibrary.lineage), or a node the card carries itself
 * (a tool-derived value, a model formula, a query column, a text column, an official file or scheme parameter).
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ColumnFieldSource, ColumnFileSource, ColumnLineage, ColumnNode, ColumnRef } from '@dsa/fixtures'
import { libraryRemote, type LineageNode, type LineageRef } from '../remote.ts'
import { useCached } from '../library/data/cache.ts'
import { Badge, Collapsible } from '../library/common/ui.tsx'
import { columnContextOf, extraInputs, formatSql, formulaText, sourceConclusion, sourceRows, sourceTone, stepFor, stepOf, type ColumnContext, type LineageStep } from './present.ts'
import css from './lineage.module.css'
import { errorText } from '../parts/error-text.ts'

/** What a header links to (TableColumn.lineage). */
export type LineageTarget = ColumnLineage

export type { ColumnContext } from './present.ts'

const NO_COLUMNS: ColumnContext = {}

const WIDTH = 420
const GAP = 6
const MARGIN = 8

/**
 * One node, loaded once per version and id and shared by every popover and the item formula.
 * @param versionId - the library version.
 * @param id - the lineage id, or null to stay idle.
 * @returns the cached node.
 */
export function useLineage(versionId: string, id: string | null) {
  return useCached(id ? `lineage:${versionId}:${id}` : null, () => libraryRemote().lineage(versionId, id as string))
}

/**
 * A header label that opens the column's lineage.
 * @param props.target - version and object the column shows.
 * @param props.children - the header text.
 * @param props.className - class of the trigger button (the table's header button style).
 * @returns the trigger and, while open, the portaled popover.
 */
export function LineageHeader({ target, children, className, title, columns, column }: {
  target: LineageTarget
  children: ReactNode
  className?: string | undefined
  title?: string | undefined
  /** The table's columns, for formula references to another column. */
  columns?: ColumnContext | undefined
  /** This column's key, so a formula that leads back to it stops. */
  column?: string | undefined
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const dialogId = useId()
  const close = useCallback((refocus: boolean) => {
    setOpen(false)
    if (refocus) anchor.current?.focus()
  }, [])
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={clsx(css.trigger, className)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        title={title ?? '查看这一列怎么算出来'}
        onClick={() => { setOpen(value => !value) }}
      >
        <span className={css.triggerText}>{children}</span>
      </button>
      {open ? <LineagePopover id={dialogId} target={target} columns={columns ?? NO_COLUMNS} column={column} anchor={anchor} onClose={close} /> : null}
    </>
  )
}

/**
 * A fixed header (a card whose columns the Client writes itself) that opens its lineage.
 * @param props.lineage - every column's lineage by key; references between them resolve within it.
 */
export function FixedHead({ lineage, column, children }: { lineage: Readonly<Record<string, ColumnLineage>>; column: string; children: ReactNode }) {
  const target = lineage[column]
  if (!target) return <>{children}</>
  const columns = columnContextOf(Object.entries(lineage).map(([key, value]) => ({ key, label: key, lineage: value })))
  return <LineageHeader target={target} columns={columns} column={column}>{children}</LineageHeader>
}

/** Position below the anchor, flipped above when there is more room there; kept inside the viewport. */
function usePlacement(anchor: RefObject<HTMLElement | null>, popover: RefObject<HTMLDivElement | null>, deps: unknown) {
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight: number; width: number } | null>(null)
  const update = useCallback(() => {
    const a = anchor.current?.getBoundingClientRect()
    if (!a) return
    const vw = window.innerWidth, vh = window.innerHeight
    const width = Math.min(WIDTH, vw - MARGIN * 2)
    const left = Math.min(Math.max(MARGIN, a.left), vw - width - MARGIN)
    const height = popover.current?.scrollHeight ?? 0
    const below = vh - a.bottom - GAP - MARGIN, above = a.top - GAP - MARGIN
    const up = height > below && above > below
    const maxHeight = Math.max(160, up ? above : below)
    const top = up ? Math.max(MARGIN, a.top - GAP - Math.min(height, maxHeight)) : a.bottom + GAP
    setPlace(current => (current && current.left === left && current.top === top && current.maxHeight === maxHeight && current.width === width ? current : { left, top, maxHeight, width }))
  }, [anchor, popover])
  useLayoutEffect(update, [update, deps])
  useEffect(() => {
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [update])
  return place
}

function LineagePopover({ id, target, columns, column, anchor, onClose }: {
  id: string
  target: LineageTarget
  columns: ColumnContext
  column: string | undefined
  anchor: RefObject<HTMLButtonElement | null>
  onClose: (refocus: boolean) => void
}) {
  // The path walked from the header; library steps are read through dsaLibrary.lineage, node steps are shown as given.
  const [path, setPath] = useState<LineageStep[]>(() => [stepOf(target, '', column)])
  const current = path[path.length - 1]!
  const first = path[0]!
  const lib = current.kind === 'lib' ? current : null
  const rootLib = first.kind === 'lib' ? first : null
  const node = useLineage(lib?.versionId ?? '', lib?.id ?? null)
  const root = useLineage(rootLib?.versionId ?? '', rootLib?.id ?? null)
  const popover = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const stepKey = `${path.length}:${lib ? lib.id : current.name}`
  const place = usePlacement(anchor, popover, `${stepKey}:${node.data ? 1 : 0}`)

  useEffect(() => {
    const down = (event: PointerEvent) => {
      const at = event.target as Node | null
      if (at && (popover.current?.contains(at) || anchor.current?.contains(at))) return
      onClose(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose(true)
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [anchor, onClose])

  // Focus follows each step so keyboard and screen-reader users land on the new node.
  useEffect(() => { heading.current?.focus() }, [stepKey, node.data])

  const open = (step: LineageStep) => { setPath(steps => [...steps, step]) }
  // A library formula's reference is an id in the same version.
  const openLib = (ref: { id: string; name: string }) => { if (lib) open({ kind: 'lib', versionId: lib.versionId, id: ref.id, name: ref.name }) }
  const openRef = (ref: ColumnRef, name: string): (() => void) | null => {
    const step = stepFor(ref, name, columns, path)
    return step ? () => { open(step) } : null
  }
  const back = (index: number) => { setPath(steps => steps.slice(0, index + 1)) }

  const data = lib ? node.data : undefined
  const title = current.kind === 'node' ? current.node.name : data?.name
  const crumbOf = (step: LineageStep, index: number): string => {
    if (step.kind === 'node') return step.node.name
    if (index === 0) return root.data ? crumbName(root.data) : '起点'
    return step.name
  }
  return createPortal(
    <div
      ref={popover}
      id={id}
      role="dialog"
      aria-label={title ? `${title}的计算方式` : '计算方式'}
      className={css.popover}
      style={place ? { left: place.left, top: place.top, width: place.width, maxHeight: place.maxHeight } : { visibility: 'hidden', left: 0, top: 0 }}
    >
      {path.length > 1 ? (
        <nav className={css.crumbs} aria-label="溯源路径">
          {path.map((step, index) => (
            index < path.length - 1 ? (
              <span key={index} className={css.crumb}>
                <button type="button" className={css.crumbButton} onClick={() => { back(index) }}>{crumbOf(step, index)}</button>
                <span aria-hidden className={css.crumbSep}>›</span>
              </span>
            ) : <span key={index} className={css.crumbCurrent} aria-current="step">{current.kind === 'node' ? current.node.name : data ? crumbName(data) : step.name}</span>
          ))}
        </nav>
      ) : null}
      {current.kind === 'node' ? <ColumnNodeBody node={current.node} heading={heading} openRef={openRef} /> : null}
      {lib && node.loading && !data ? <p className={css.status}>正在读取计算方式…</p> : null}
      {lib && node.error ? <p className={css.status}>读不到计算方式：{errorText(node.error)}</p> : null}
      {lib && !node.loading && !node.error && data === null ? <p className={css.status}>指标库里没有这一列对应的对象。</p> : null}
      {data ? <NodeBody node={data} heading={heading} onOpen={openLib} /> : null}
    </div>,
    document.body,
  )
}

/** A rule shares its item's name with the metric it scores; the crumb says which one it is. */
function crumbName(node: LineageNode): string {
  return node.kind === 'scoringRule' ? `${node.name}得分` : node.name
}

/** What the description of each kind is, shown before it. */
const DESCRIPTION_LABEL: Partial<Record<LineageNode['kind'], string>> = {
  metric: '方案定义', measure: '方案口径', scoringRule: '计分规则', gradeRule: '评级规则', override: '覆盖条件', payoutRule: '奖惩规则', target: '目标值',
}

function NodeBody({ node, heading, onOpen }: {
  node: LineageNode
  heading: RefObject<HTMLHeadingElement>
  onOpen: (ref: { id: string; name: string }) => void
}) {
  const extra = extraInputs(node)
  return (
    <div className={css.body}>
      <header className={css.head}>
        <span className={css.kind}>{node.kindLabel}</span>
        <h3 ref={heading} tabIndex={-1} className={css.title}>{node.name}{node.unit ? <span className={css.unit}>（{node.unit}）</span> : null}</h3>
        {node.provisional ? <Badge tone="warn">暂定口径</Badge> : null}
      </header>

      {node.formula?.length ? (
        <p className={css.formula} aria-label={`公式：${formulaText(node.formula)}`}>
          {node.formula.map((token, index) => (
            token.ref === undefined
              ? <span key={index} className={css.op}>{token.text}</span>
              : (
                <button key={index} type="button" className={css.ref} onClick={() => { onOpen({ id: token.ref, name: token.text }) }} title={`查看「${token.text}」怎么来的`}>
                  {token.text}
                </button>
              )
          ))}
        </p>
      ) : null}

      {node.source !== undefined ? <SourceBlock node={node} /> : null}

      {node.description ? (
        <p className={css.description}>
          {DESCRIPTION_LABEL[node.kind] ? <span className={css.descriptionLabel}>{DESCRIPTION_LABEL[node.kind]}</span> : null}
          {node.description}
        </p>
      ) : null}

      {extra.length ? (
        <section className={css.section}>
          <h4 className={css.sectionTitle}>{node.formula?.some(token => token.ref !== undefined) ? '还用到' : '由这些计算'}</h4>
          <div className={css.inputs}>
            <Collapsible items={extra} initial={6} moreLabel={rest => `展开其余 ${rest} 项`} render={(input: LineageRef) => (
              <button type="button" className={css.chip} onClick={() => { onOpen({ id: input.id, name: input.name }) }}>{input.name}</button>
            )} />
          </div>
        </section>
      ) : null}

      {node.facts.length ? (
        <dl className={css.facts}>
          {node.facts.map((fact, index) => (
            <div key={`${fact.label}:${index}`} className={css.factRow}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>
          ))}
        </dl>
      ) : null}

      {node.decisions.length ? <p className={css.note}>代确认口径：{node.decisions.join('；')}</p> : null}
      {node.quote ? <p className={css.quote}>方案原文：“{node.quote}”</p> : null}
    </div>
  )
}

function SourceBlock({ node }: { node: LineageNode }) {
  const [showSql, setShowSql] = useState(false)
  const source = node.source
  if (source === null || source === undefined) {
    return (
      <section className={css.source}>
        <h4 className={css.sectionTitle}>数据来源</h4>
        <p className={css.sourceLine}>还没有字段映射：不知道从哪张表的哪一列取数。在考核项的“度量与映射”里补上映射后，这里会显示表、列和查询语句。</p>
      </section>
    )
  }
  return (
    <section className={css.source}>
      <h4 className={css.sectionTitle}>
        数据来源
        <Badge tone={sourceTone(source.state)}>{source.state}</Badge>
        {source.synthetic ? <Badge tone="neutral">合成数据</Badge> : source.sample ? <Badge tone="neutral">样例数据</Badge> : null}
      </h4>
      <p className={css.sourceLine}>{sourceConclusion(source)}</p>
      <dl className={css.facts}>
        {sourceRows(source).map((row, index) => (
          <div key={`${row.label}:${index}`} className={css.factRow}>
            <dt>{row.label}</dt>
            <dd>{row.code ? <code className={css.code}>{row.value}</code> : row.value}</dd>
          </div>
        ))}
        {source.verification?.rows !== undefined ? (
          <div className={css.factRow}>
            <dt>验证</dt>
            <dd>{`${source.verification.at ?? ''} 读到 ${source.verification.rows} 行${source.verification.nulls ? `，${source.verification.nulls} 个空值` : '，无空值'}${source.verification.matchesTruth ? '，与合成真值一致' : ''}`.trim()}</dd>
          </div>
        ) : null}
      </dl>
      {source.note ? <p className={css.description}>{source.note}</p> : null}
      <button type="button" className={css.sqlToggle} aria-expanded={showSql} onClick={() => { setShowSql(value => !value) }}>
        <IconChevronDownOutlineRegular size={12} className={clsx(!showSql && css.chevronClosed)} />
        {showSql ? '收起查询语句' : '查看查询语句'}
      </button>
      {showSql ? <pre className={css.sql}><code>{formatSql(source.sql)}</code></pre> : null}
    </section>
  )
}

/** What the description of each inline kind is, shown before it. */
const NODE_DESCRIPTION_LABEL: Partial<Record<ColumnNode['kind'], string>> = {
  derived: '说明', model: '口径', query: '说明', text: '这一列', scheme: '说明',
}

function ColumnNodeBody({ node, heading, openRef }: {
  node: ColumnNode
  heading: RefObject<HTMLHeadingElement>
  openRef: (ref: ColumnRef, name: string) => (() => void) | null
}) {
  return (
    <div className={css.body}>
      <header className={css.head}>
        <span className={css.kind}>{node.kindLabel}</span>
        <h3 ref={heading} tabIndex={-1} className={css.title}>{node.name}{node.unit ? <span className={css.unit}>（{node.unit}）</span> : null}</h3>
        {node.complex ? <Badge tone="neutral">复杂查询</Badge> : null}
      </header>

      {node.formula?.length ? (
        <p className={css.formula} aria-label={`公式：${formulaText(node.formula)}`}>
          {node.formula.map((token, index) => {
            if (token.ref === undefined) return <span key={index} className={css.op}>{token.text}</span>
            const go = openRef(token.ref, token.text)
            return go
              ? <button key={index} type="button" className={css.ref} onClick={go} title={`查看「${token.text}」怎么来的`}>{token.text}</button>
              : <span key={index} className={css.refStop} title="已在上一层打开">{token.text}</span>
          })}
        </p>
      ) : null}

      {node.verified ? (
        <p className={css.note}>已按 {node.verified.rows} 行验算{node.verified.against.length ? `（${node.verified.against.join('、')}）` : ''}</p>
      ) : null}

      {node.complex ? <p className={css.description}>这一列来自一段复杂查询（含子查询、CTE 或集合运算），无法逐字段拆开；下面是这一列在查询里的写法和完整查询。</p> : null}

      {node.source ? <FieldSourceBlock source={node.source} /> : null}
      {node.file ? <FileSourceBlock file={node.file} /> : null}

      {node.description ? (
        <p className={css.description}>
          {NODE_DESCRIPTION_LABEL[node.kind] ? <span className={css.descriptionLabel}>{NODE_DESCRIPTION_LABEL[node.kind]}</span> : null}
          {node.description}
        </p>
      ) : null}

      {node.facts.length ? (
        <dl className={css.facts}>
          {node.facts.map((fact, index) => (
            <div key={`${fact.label}:${index}`} className={css.factRow}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>
          ))}
        </dl>
      ) : null}

      {node.quote ? <p className={css.quote}>方案原文：“{node.quote}”</p> : null}
    </div>
  )
}

function FieldSourceBlock({ source }: { source: ColumnFieldSource }) {
  const [showSql, setShowSql] = useState(false)
  return (
    <section className={css.source}>
      <h4 className={css.sectionTitle}>
        数据来源
        {source.synthetic ? <Badge tone="neutral">合成数据</Badge> : source.sample ? <Badge tone="neutral">样例数据</Badge> : null}
      </h4>
      <p className={css.sourceLine}>{sourceConclusion(source)}</p>
      <dl className={css.facts}>
        {sourceRows(source).map((row, index) => (
          <div key={`${row.label}:${index}`} className={css.factRow}>
            <dt>{row.label}</dt>
            <dd>{row.code ? <code className={css.code}>{row.value}</code> : row.value}</dd>
          </div>
        ))}
      </dl>
      {source.sql ? (
        <>
          <button type="button" className={css.sqlToggle} aria-expanded={showSql} onClick={() => { setShowSql(value => !value) }}>
            <IconChevronDownOutlineRegular size={12} className={clsx(!showSql && css.chevronClosed)} />
            {showSql ? '收起查询语句' : '查看查询语句'}
          </button>
          {showSql ? <pre className={css.sql}><code>{formatSql(source.sql)}</code></pre> : null}
        </>
      ) : null}
    </section>
  )
}

function FileSourceBlock({ file }: { file: ColumnFileSource }) {
  return (
    <section className={css.source}>
      <h4 className={css.sectionTitle}>
        数据来源
        {file.synthetic ? <Badge tone="warn">不是真实结算</Badge> : null}
      </h4>
      <p className={css.sourceLine}>{`取自官方结算文件${file.column ? `的「${file.column}」列` : ''}`}</p>
      <dl className={css.facts}>
        <div className={css.factRow}><dt>文件</dt><dd><code className={css.code}>{file.file}</code></dd></div>
        {file.sheet ? <div className={css.factRow}><dt>工作表</dt><dd>{file.sheet}</dd></div> : null}
        {file.column ? <div className={css.factRow}><dt>列</dt><dd>{file.column}</dd></div> : null}
      </dl>
      {file.synthetic ? <p className={css.description}>这份官方结果由本次运行生成，用来演示对账，不是真实结算。</p> : null}
    </section>
  )
}

