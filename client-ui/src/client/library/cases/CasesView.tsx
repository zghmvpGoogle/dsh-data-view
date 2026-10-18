/** 模板与用例: scoring templates with their evaluators, and every test case with its computed result. */
import { useState } from 'react'
import clsx from 'clsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { Tag } from '../../parts/Tag.tsx'
import common from '../common/common.module.css'
import { Panel } from '../common/primitives.tsx'
import { useModel, type CaseRow, type TemplateModel } from '../data/index.ts'
import css from './cases.module.css'

function TemplateCard({ template, active, onPick }: { template: TemplateModel; active: boolean; onPick: () => void }) {
  const { tests } = template
  const pct = tests.total ? Math.round(tests.passed / tests.total * 100) : 0
  return (
    <button type="button" aria-pressed={active} className={clsx(css.card, active && css.cardActive)} onClick={onPick}>
      <span className={common.row}>
        <strong className={common.grow}>{template.name}</strong>
        <Tag tone={template.evaluator ? 'success' : 'warning'}>{template.evaluator ? '有求值器' : '无求值器'}</Tag>
      </span>
      <span className={common.mono}>{template.id}</span>
      <span className={css.text}>{template.usedBy} 条规则使用 · {template.evaluator ? `用例 ${tests.total} 条，通过 ${tests.passed}` : `用例 ${tests.total} 条，未执行`}</span>
      <span className={css.track} aria-hidden><span className={clsx(css.fill, !template.evaluator && css.fillWarn)} style={{ width: `${pct}%` }} /></span>
    </button>
  )
}

const RESULT = { pass: ['success', '通过'], fail: ['danger', '不符'], none: ['warning', '未执行'] } as const

function CaseTable({ rows }: { rows: CaseRow[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, 40)
  return (
    <div className={css.scroll}>
      <div className={css.table}>
        <div className={`${css.grid} ${css.thead}`}><span>用例</span><span>规则</span><span>输入</span><span>期望</span><span>求值</span><span>结果</span></div>
        {shown.map(row => (
          <div key={row.id} className={css.grid}>
            <span className={common.mono}>{row.id}</span>
            <span className={css.text} title={row.note || undefined}>{row.ruleName}</span>
            <span className={`${css.text} ${common.mono}`}>{row.input}</span>
            <span className={css.text}>{row.expected}</span>
            <span className={css.text}>{row.got ?? '—'}</span>
            <span><Tag tone={RESULT[row.result][0]}>{RESULT[row.result][1]}</Tag></span>
          </div>
        ))}
        {rows.length === 0 ? <p className={common.empty}>没有用例。</p> : null}
      </div>
      {!all && rows.length > shown.length ? <Button size="sm" onClick={() => { setAll(true) }}>显示全部 {rows.length} 条</Button> : null}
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
  return (
    <section className={css.view} aria-label="模板与用例">
      <p className={css.lead}>每种计分模板都要有求值器，用例才能自动执行。没有求值器的模板，其用例目前等于没测。共 {tests.total} 条用例，可执行 {tests.executable} 条，通过 {tests.passed} 条。</p>
      <div className={css.cards}>
        {model.templates.map(template => (
          <TemplateCard key={template.id} template={template} active={templateId === template.id} onPick={() => { setTemplateId(templateId === template.id ? '' : template.id) }} />
        ))}
      </div>
      <Panel title={templateId ? `用例 · ${model.templates.find(t => t.id === templateId)?.name ?? templateId}` : '全部用例'}>
        <CaseTable key={templateId} rows={rows} />
      </Panel>
    </section>
  )
}
