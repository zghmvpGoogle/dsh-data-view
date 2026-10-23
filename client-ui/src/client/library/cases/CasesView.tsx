/** 模板与用例: scoring templates and every test case with its computed result. */
import { useState } from 'react'
import clsx from 'clsx'
import { termOf } from '../../parts/terms.ts'
import { Badge, EmptyState, IdText, StatCard, StatGrid } from '../common/ui.tsx'
import { Panel } from '../common/primitives.tsx'
import { useModel, type CaseRow, type TemplateModel } from '../data/index.ts'
import { caseGroupSummary, casePassBadge, groupCases, templateLabel, type CaseGroup } from './groups.ts'
import css from './cases.module.css'

function templateTitle(id: string, name: string): string {
  const zh = termOf(id)
  if (zh !== id) return zh
  if (/[\u4e00-\u9fff]/.test(name)) return name
  return '计分模板'
}

function TemplateCard({ template, active, onPick }: { template: TemplateModel; active: boolean; onPick: () => void }) {
  const { tests } = template
  const title = templateTitle(template.id, template.name)
  const pct = tests.total ? Math.round(tests.passed / tests.total * 100) : 0
  return (
    <article className={clsx(css.card, active && css.cardOn)}>
      <button type="button" aria-pressed={active} className={css.cardButton} onClick={onPick}>
        <span className={css.cardTop}>
          <strong className={css.cardName}>{title}</strong>
          <Badge tone={template.evaluator ? 'ok' : 'warn'}>{template.evaluator ? '有求值器' : '无求值器'}</Badge>
        </span>
        <span className={css.meta}>
          {template.usedBy} 条规则使用
          {template.evaluator ? ` · 通过 ${tests.passed} / ${tests.total}` : ` · ${tests.total} 条未执行`}
        </span>
        {template.evaluator ? (
          <span className={css.track} aria-hidden><span className={css.fill} style={{ width: `${pct}%` }} /></span>
        ) : (
          <span className={css.trackWarn}>没有求值器，用例不会自动执行</span>
        )}
      </button>
      <IdText value={template.id} label={title} />
    </article>
  )
}

function ResultMark({ result }: { result: CaseRow['result'] }) {
  if (result === 'pass') return <Badge tone="ok">通过</Badge>
  if (result === 'fail') return <Badge tone="error">失败</Badge>
  return (
    <span className={css.caution}>
      <Badge tone="warn">未执行</Badge>
      <span>没有求值器</span>
    </span>
  )
}

function CaseRows({ rows }: { rows: CaseRow[] }) {
  return (
    <>
      <div className={css.wide}>
        <table className={css.table}>
          <thead>
            <tr>
              <th className={css.num} scope="col">输入</th>
              <th className={css.num} scope="col">期望</th>
              <th className={css.num} scope="col">实际</th>
              <th scope="col">结果</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.id} data-result={row.result}>
                <td className={css.num}>{row.input}</td>
                <td className={css.num}>{row.expected}</td>
                <td className={css.num}>{row.got ?? '—'}</td>
                <td><ResultMark result={row.result} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className={css.narrow}>
        {rows.map(row => (
          <li key={row.id} className={css.caseCard} data-result={row.result}>
            <dl className={css.metrics}>
              <div><dt>输入</dt><dd>{row.input}</dd></div>
              <div><dt>期望</dt><dd>{row.expected}</dd></div>
              <div><dt>实际</dt><dd>{row.got ?? '—'}</dd></div>
            </dl>
            <ResultMark result={row.result} />
          </li>
        ))}
      </ul>
    </>
  )
}

function CaseGroupBlock({ group, open, onToggle }: { group: CaseGroup<CaseRow>; open: boolean; onToggle: () => void }) {
  const summary = caseGroupSummary(group.rows)
  const badge = casePassBadge(group.rows)
  const template = templateLabel(group.template)
  const passed = group.rows.filter(row => row.result === 'pass').length
  return (
    <section className={css.group} aria-label={group.ruleName}>
      <button type="button" className={css.groupHead} aria-expanded={open} onClick={onToggle}>
        <span className={css.ruleName}>{group.ruleName}</span>
        {open ? (
          <>
            {template ? <span className={css.meta}>{template}</span> : null}
            <span title={badge.label === '未执行' ? '没有求值器，未执行' : `通过 ${passed} / ${group.rows.length}`}>
              <Badge tone={badge.tone}>{badge.label}</Badge>
            </span>
          </>
        ) : (
          <>
            <span className={css.sep} aria-hidden>·</span>
            <span className={css.summary} data-tone={badge.tone}>{summary}</span>
          </>
        )}
        <span className={css.grow} />
        <span className={css.more}>{open ? '收起' : '展开'}</span>
      </button>
      {open ? (
        <div className={css.groupBody}>
          {group.notes.map(note => <p key={note} className={css.groupNote}>{note}</p>)}
          <CaseRows rows={group.rows} />
        </div>
      ) : null}
    </section>
  )
}

function CaseTable({ rows }: { rows: CaseRow[] }) {
  const groups = groupCases(rows)
  // null until the reader toggles, so a late-arriving list still opens the first group.
  const [picked, setPicked] = useState<ReadonlySet<number> | null>(null)
  const open = picked ?? new Set(groups.length > 0 ? [0] : [])
  if (rows.length === 0) return <EmptyState>没有用例。换一个模板，或查看全部。</EmptyState>
  function toggle(index: number) {
    setPicked(current => {
      const next = new Set(current ?? (groups.length > 0 ? [0] : []))
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }
  return (
    <div className={css.cases}>
      {groups.map((group, index) => (
        <CaseGroupBlock key={`${group.rule}:${index}`} group={group} open={open.has(index)} onToggle={() => { toggle(index) }} />
      ))}
    </div>
  )
}

/**
 * Render the templates and test cases view.
 * @returns the view.
 */
export function CasesView() {
  const model = useModel()
  const [templateId, setTemplateId] = useState('')
  const rows = model.cases.filter(row => templateId === '' || row.template === templateId)
  const { tests } = model.kpi
  const picked = model.templates.find(item => item.id === templateId)
  const title = picked ? `用例 · ${templateTitle(picked.id, picked.name)}` : '全部用例'
  const missing = model.templates.some(item => !item.evaluator)
  return (
    <section className={css.view} aria-label="模板与用例">
      <StatGrid>
        <StatCard label="用例" value={String(tests.total)} note="方案原文例子" />
        <StatCard
          label="可执行"
          value={String(tests.executable)}
          note={tests.executable < tests.total ? '其余没有求值器' : '都能自动执行'}
          tone={tests.executable < tests.total ? 'warn' : 'ok'}
        />
        <StatCard
          label="通过"
          value={String(tests.passed)}
          note="与期望一致"
          tone={tests.executable > 0 && tests.passed === tests.executable ? 'ok' : tests.passed < tests.executable ? 'warn' : 'neutral'}
        />
      </StatGrid>
      {missing ? <p className={css.lead}>没有求值器的模板，用例不会自动执行，结果用注意色标出，不是失败。</p> : null}
      {model.templates.length === 0 ? <EmptyState>没有计分模板。</EmptyState> : (
        <div className={css.cards}>
          {model.templates.map(template => (
            <TemplateCard
              key={template.id}
              template={template}
              active={templateId === template.id}
              onPick={() => { setTemplateId(templateId === template.id ? '' : template.id) }}
            />
          ))}
        </div>
      )}
      <Panel title={title}>
        <CaseTable key={templateId} rows={rows} />
      </Panel>
    </section>
  )
}
