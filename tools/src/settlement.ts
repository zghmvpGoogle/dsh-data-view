// Settlement tools (docs/review-2026-10-29.md §6.5): freeze this month's data as a draft settlement, list them, and
// publish one after the user's approval. A published settlement is the baseline the other tools read (publishedRun);
// a computation that is not it is labelled 试算 on its card.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { RunServices } from './run-util.ts'
import { loadRun, pickEntry } from './run-util.ts'
import { engineRun } from './compute.ts'
import { readPath } from './state.ts'
import { notFound, step, str, type Args, type ToolOutcome } from './handlers.ts'
import type { MappingFacts, SettlementSummary } from '@dsa/library-host'

type Svc = RunServices & { runStore: RunServices['runStore'] & { dataSource(): Promise<{ kind: string; mappings: { file: string | null; measures: number; verified: number } }> } }

/** The step card: the settlement and its checks. */
function card(tool: string, s: SettlementSummary, summary: string) {
  return step(tool, summary, s.checks.some(c => c.state === 'fail') ? 'warning' : 'ok', [
    { label: '结算批次', value: `${s.id}（${s.state}）` },
    ...s.checks.map(c => ({ label: c.label, value: `${c.state === 'pass' ? '通过' : c.state === 'warning' ? '注意' : '不通过'}：${c.detail}` })),
  ])
}

/** What the model reads of a settlement: no run payload, the checks spelled out. */
function brief(s: SettlementSummary) {
  return {
    id: s.id, city: s.city, period: s.period, state: s.state, runId: s.runId, createdAt: s.createdAt,
    library: s.library, engine: s.engine, input: { source: s.input.label, stations: s.input.stations, fetchedAt: s.input.fetchedAt, hash: s.input.hash },
    checks: s.checks.map(c => `${c.state === 'pass' ? '通过' : c.state === 'warning' ? '注意' : '不通过'} · ${c.label}：${c.detail}`),
    ...(s.history.length > 1 ? { history: s.history.map(h => `${h.at.slice(0, 16)} ${h.state} ${h.by}${h.note ? `（${h.note}）` : ''}`) } : {}),
  }
}

async function mappingFacts(svc: Svc): Promise<MappingFacts | null> {
  try {
    const status = await svc.runStore.dataSource()
    if (status.kind !== 'warehouse') return null
    const file = status.mappings.file
    const path = file ? readPath(resolve(svc.proposalService.repoRoot, file)) : null
    const hash = path && existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16) : null
    return { file, hash, measures: status.mappings.measures, verified: status.mappings.verified }
  } catch { return null }
}

/** settlement_create: compute the month on the data source now (not the published baseline) and freeze it as a draft. */
export async function settlementCreate(svc: Svc, args: Args, by: string): Promise<ToolOutcome> {
  if (!svc.settlementStore) return notFound('settlement_create', '结算批次没有加载')
  const entry = pickEntry(svc.store, args)
  if (!entry) return notFound('settlement_create', '没有可用的指标库版本：给 city 或 versionId')
  const ready = await engineRun(svc, entry, null, { live: true })
  if ('error' in ready) return notFound('settlement_create', ready.error)
  const loaded = loadRun(svc, ready.summary.id)
  if (!loaded) return notFound('settlement_create', `运行 ${ready.summary.id} 没有写入`)
  const created = svc.settlementStore.create(loaded.run, { by, mappings: await mappingFacts(svc) })
  const failed = created.checks.some(c => c.state === 'fail')
  return {
    value: {
      ...brief(created),
      next: failed ? '有检查不通过，这个批次不能发布；先处理不通过的项目' : '草稿已冻结：确认检查项后，用户同意时调 settlement_publish 发布（需要用户审批）',
    },
    meta: card('settlement_create', created, `${created.city} ${created.period} 结算批次草稿`),
  }
}

/** settlement_list: the city's settlements, newest first, and which one is published. */
export function settlementList(svc: Svc, args: Args): ToolOutcome {
  if (!svc.settlementStore) return notFound('settlement_list', '结算批次没有加载')
  const entry = str(args.city) || str(args.versionId) ? pickEntry(svc.store, args) : null
  const list = svc.settlementStore.list(entry ? { city: entry.scope.values.join('、'), period: entry.period } : {})
  return { value: { settlements: list.slice(0, 10).map(brief), total: list.length, ...(list.length ? {} : { note: '还没有结算批次：工具结果都是试算' }) },
    meta: step('settlement_list', `${list.length} 个结算批次`, 'ok', list.slice(0, 10).map(s => ({ label: `${s.city} ${s.period}`, value: `${s.id}（${s.state}）` }))) }
}

/** settlement_publish: publish a draft after dsh approval; the month's published one before is superseded. */
export function settlementPublish(svc: Svc, args: Args, by: string): ToolOutcome {
  if (!svc.settlementStore) return notFound('settlement_publish', '结算批次没有加载')
  const id = str(args.id)
  try {
    const published = svc.settlementStore.publish(id, by, str(args.note) || undefined)
    return { value: { ...brief(published), next: '已发布：本月的工具结果以这个批次为基线，其余计算标“试算”' }, meta: card('settlement_publish', published, `${published.city} ${published.period} 结算批次已发布`) }
  } catch (error) {
    return notFound('settlement_publish', error instanceof Error ? error.message : String(error), { id })
  }
}
