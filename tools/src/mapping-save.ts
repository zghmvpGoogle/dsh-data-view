// mapping_save: the assistant's way to write a field mapping. Same trial and save as the 度量与映射 page
// (mapping-edit.ts); dsh asks the user before it runs (pre-execute ask in index.ts). With dryRun it only tries.
import { formatPlain } from '@dsa/fixtures'
import type { CellValue, StepMeta, TableColumn } from '@dsa/fixtures'
import type { LibraryStore } from '@dsa/library-host/store'
import { fieldNode, inline, textNode } from './column-lineage.ts'
import { mappingEditorFor, type DataHost } from './data-tools.ts'
import { clip, notFound, step, str, type Args, type ToolOutcome } from './handlers.ts'
import type { MappingDraft, MappingTrial } from './mapping-edit.ts'
import { pickEntry } from './run-util.ts'

const quoted = (expr: string): string[] => [...expr.matchAll(/"([^"]+)"/g)].map(m => m[1]!)

/** The draft fields of the call. */
export function draftOfArgs(args: Args): MappingDraft {
  const kind = str(args.kind) === 'entity' ? 'entity' : 'measure'
  const pick = (key: string) => (str(args[key]) ? { [key]: str(args[key]) } : {})
  return { kind, ...pick('table'), ...pick('value'), ...pick('keyColumn'), ...pick('dateColumn'), ...pick('monthColumn'), ...pick('filter'), ...pick('sql'), ...pick('dailySql'), ...pick('note') }
}

function sampleColumns(trial: MappingTrial, draft: MappingDraft): TableColumn[] {
  const source = { dataSource: trial.source.label, synthetic: trial.source.synthetic, sample: false }
  const cols: TableColumn[] = [
    { key: 'station', label: '站点', lineage: inline(textNode('站点', '站点映射（站点列表）返回的站点 ID 和名称，按 ID 排序，最多 20 个。')) },
  ]
  if (trial.kind === 'measure' && draft.sql) {
    cols.push({ key: 'value', label: trial.target.name, align: 'end', lineage: inline(textNode(trial.target.name, `整段查询取的值：${clip(draft.sql, 400)}`)) })
  } else if (trial.kind === 'measure') {
    cols.push({
      key: 'value', label: trial.target.name, align: 'end',
      lineage: inline(fieldNode(trial.target.name, {
        ...source, columns: quoted(draft.value ?? ''), groupBy: [draft.keyColumn ?? ''],
        ...(draft.table ? { table: draft.table } : {}), ...(draft.value ? { expression: draft.value } : {}), ...(draft.filter ? { filter: draft.filter } : {}),
      })),
    })
  }
  return cols
}

/** The result card: whether it passed, what was written, and the sample rows. */
function card(trial: MappingTrial, draft: MappingDraft, saved: { file: string; replaced: boolean } | null): StepMeta {
  const passed = trial.ok
  const status: StepMeta['status'] = passed ? (trial.source.synthetic ? 'assumption' : 'ok') : 'warning'
  const what = trial.kind === 'entity' ? '站点映射' : `${trial.target.name}（${trial.target.id}）`
  const summary = saved ? `已保存 ${what} 的映射` : passed ? `${what} 试算通过，未保存` : `${what} 试算没有通过`
  const facts: StepMeta['facts'] = [
    { label: '度量', value: what },
    { label: '数据源', value: `${trial.source.label}${trial.source.synthetic ? '（合成数据）' : ''}` },
    { label: '城市与月份', value: `${trial.cities.join('、')} ${trial.period}` },
    ...(trial.kind === 'measure' && draft.sql ? [
      { label: '查询', value: clip(draft.sql, 240) },
      ...(draft.dailySql ? [{ label: '按日查询', value: clip(draft.dailySql, 240) }] : []),
    ] : trial.kind === 'measure' ? [
      { label: '取值', value: `${draft.table} · ${draft.value}` },
      { label: '站点键 / 时间', value: `${draft.keyColumn} / ${draft.dateColumn ? `日期列 ${draft.dateColumn}` : `月份列 ${draft.monthColumn}`}` },
      ...(draft.filter ? [{ label: '过滤', value: draft.filter }] : []),
    ] : [{ label: '查询', value: clip(draft.sql, 240) }]),
    { label: '试算', value: trial.kind === 'entity' ? `${trial.stations} 个站点` : `${trial.withValue} / ${trial.stations} 个站点有值` },
    ...(trial.problems.length ? [{ label: '没通过', value: trial.problems.join('；') }] : []),
    ...(trial.warnings.length ? [{ label: '提示', value: trial.warnings.join('；') }] : []),
    { label: '验证', value: saved ? '试算通过，记为已验证（by trial）' : passed ? '试算通过；保存后记为已验证' : '没有保存' },
    ...(saved ? [{ label: '映射文件', value: `${saved.file}${saved.replaced ? '（替换原映射）' : '（新增）'}` }] : []),
  ]
  // trial values are a temporary read of the mapping, not a computed result
  const rows: Record<string, CellValue>[] = trial.sample.map(s => ({
    station: `${s.name}（${s.station}）`,
    ...(trial.kind === 'measure' ? { value: s.value === null ? '—' : { v: s.value, tag: 'temporary' as const, text: formatPlain(s.value, 4) } } : {}),
  }))
  return step('mapping_save', summary, status, facts, rows.length ? { columns: sampleColumns(trial, draft), rows, totalRows: trial.kind === 'entity' ? trial.stations : trial.withValue } : undefined)
}

/**
 * mapping_save: try, then (unless dryRun) save one mapping into the primary data source's mapping file.
 * @param origin - who writes; the tool always writes as `model`.
 */
export async function mappingSave(svc: DataHost & { store: LibraryStore }, args: Args, sessionId?: string): Promise<ToolOutcome> {
  const entry = pickEntry(svc.store, args)
  if (!entry) return notFound('mapping_save', '没有找到指标库版本：给 city 或 versionId')
  const draft = draftOfArgs(args)
  const measure = str(args.measure)
  if (draft.kind === 'measure' && !measure) return notFound('mapping_save', '缺少 measure：度量的 id 或名称')
  const editor = mappingEditorFor(svc)
  const dryRun = args.dryRun === true
  try {
    if (dryRun) {
      const trial = await editor.trial(entry.versionId, measure, draft)
      return { value: { ok: trial.ok, saved: false, dryRun: true, trial, provisional: false, decisionKeys: [] }, meta: card(trial, draft, null) }
    }
    const saved = await editor.save(entry.versionId, measure, draft, 'model', sessionId)
    return {
      value: { ok: true, saved: true, file: saved.file, replaced: saved.replaced, trial: saved.trial, provisional: false, decisionKeys: [], next: '映射已记为已验证（试算通过）。依赖它的指标重新 metric_compute 后不再因这个度量带“假设”标签。' },
      meta: card(saved.trial, draft, saved),
    }
  } catch (error) {
    const trial = (error as { trial?: MappingTrial }).trial
    const message = error instanceof Error ? error.message : String(error)
    if (trial) return { value: { ok: false, saved: false, error: message, trial, provisional: false, decisionKeys: [] }, meta: card(trial, draft, null) }
    return notFound('mapping_save', message)
  }
}
