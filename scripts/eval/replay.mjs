#!/usr/bin/env node
// Replay recorded dsh sessions against a read-only warehouse and measure render-gate false accepts.
// Run ids hash the library and the city input, so they stay put when both match. tb_ and sql_ ids mix in
// Date.now() and a process counter, so they are remapped in the order each tool minted them.
//
// Each session runs in its own process: tool tables and sql results live in module memory, and a later
// session must not see an earlier session's tables for the same run id.
//
// Usage
//   node scripts/eval/replay.mjs --db <warehouse.db> --since <unix seconds> [--sessions-dir ~/.dsh/sessions] [--out <json>]
//   node scripts/eval/replay.mjs --db <warehouse.db> --session <session dir> [--session <dir> ...] [--out <json>]
// --unbound-as-inferred: a conclusion number with no trace, from or formula is resent as inferred first, as a refusal asks.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import {
  READONLY_TOOLS, formatSummary, idKind, originalRenderKind, parseResultValue, producedIdPairs, remapIds,
  sessionStartMs, sinceMs, summarize, toolCallsOf, planPerturbations, applyPerturbation, judgePerturbation, inferUnbound,
} from './replay-lib.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '../..')
const READONLY = new Set(READONLY_TOOLS)

function parseCli(argv) {
  const out = { sessions: [], sessionsDir: join(process.env.HOME ?? '', '.dsh/sessions'), since: null, db: '', out: '', quiet: false, unboundAsInferred: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => {
      const value = argv[++i]
      if (value === undefined) throw new Error(`缺少 ${arg} 的参数`)
      return value
    }
    if (arg === '--db') out.db = next()
    else if (arg === '--since') out.since = next()
    else if (arg === '--sessions-dir') out.sessionsDir = next()
    else if (arg === '--session') out.sessions.push(next())
    else if (arg === '--out') out.out = next()
    else if (arg === '--quiet') out.quiet = true
    else if (arg === '--unbound-as-inferred') out.unboundAsInferred = true
    else if (arg === '--help') out.help = true
    else throw new Error(`不认识的参数 ${arg}`)
  }
  return out
}

function findSessionDirs(root) {
  const found = []
  const walk = (dir, depth) => {
    let entries = []
    try { entries = readdirSync(dir) } catch { return }
    for (const name of entries) {
      const full = join(dir, name)
      let st
      try { st = statSync(full) } catch { continue }
      if (!st.isDirectory()) continue
      if (name === 'session.v4.jsonl.zstd') continue
      const file = join(full, 'session.v4.jsonl.zstd')
      try {
        if (statSync(file).isFile()) { found.push(full); continue }
      } catch { /* not a session dir */ }
      if (depth < 3) walk(full, depth + 1)
    }
  }
  try {
    if (statSync(join(root, 'session.v4.jsonl.zstd')).isFile()) return [root]
  } catch { /* root is a sessions directory */ }
  walk(root, 0)
  return found
}

function loadEvents(dir) {
  const file = join(dir, 'session.v4.jsonl.zstd')
  const text = execFileSync('zstd', ['-dc', file], { maxBuffer: 64 * 1024 * 1024 }).toString('utf8')
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line))
}

function numOf(cell) {
  if (typeof cell === 'number' && Number.isFinite(cell)) return cell
  if (cell && typeof cell === 'object' && typeof cell.v === 'number') return cell.v
  return null
}

function catalogOf(svc, sessionId, ids, toolTable, sqlResult, sqlResultsFor, loadRun) {
  const tables = {}
  const want = new Set(ids)
  const addTool = table => {
    if (!table || tables[table.id]) return
    tables[table.id] = {
      kind: 'tool',
      columns: table.columns.map(column => ({
        key: column.key,
        label: column.label,
        numeric: table.rows.some(row => numOf(row[column.key]) !== null),
      })),
      rows: table.rows,
    }
  }
  const addSql = result => {
    if (!result || tables[result.id]) return
    tables[result.id] = {
      kind: 'sql',
      columns: result.columns.map(name => ({
        key: name,
        label: name,
        numeric: result.rows.some(row => typeof row[name] === 'number' || numOf(row[name]) !== null),
      })),
      rows: result.rows,
    }
  }
  for (const id of want) {
    if (id.startsWith('tb_')) addTool(toolTable(id))
    if (id.startsWith('sql_')) addSql(sqlResult(id))
  }
  for (const result of sqlResultsFor(sessionId)) addSql(result)
  const runs = {}
  for (const id of want) {
    if (!id.startsWith('run-') || runs[id]) continue
    const loaded = loadRun(svc, id)
    if (!loaded) continue
    const scores = loaded.run.result?.scores ?? []
    const traces = {}
    for (const [traceId, node] of Object.entries(loaded.run.result?.traces ?? {})) {
      if (node && typeof node.value === 'number') traces[traceId] = node.value
    }
    const below80 = scores.filter(score => typeof score.total?.value === 'number' && score.total.value < 80).length
    runs[id] = {
      stations: Array.isArray(scores) && scores.length ? scores.length : loaded.run.stations,
      below80,
      traces,
    }
  }
  return { tables, runs }
}

async function loadApis() {
  const [
    { metricCompute, scoreCompute },
    { stationDiagnose },
    { scoreSimulate },
    { catalogDescribeTool, catalogListTool, dataProfileTool, sqlQueryTool },
    { metricGet, metricLineage, metricSearch, schemeDiff },
    { decisionGet },
    { reconcileTool },
    { renderReply },
    { checkRenderNumbers },
    { openWarehouseFromEnv, resetWarehouseCache },
    { toolTable },
    { sqlResult, sqlResultsFor },
    { loadRun },
    { tempHost, REPO: repo },
    fixtures,
  ] = await Promise.all([
    import('../../tools/src/compute.ts'),
    import('../../tools/src/diagnose.ts'),
    import('../../tools/src/simulate.ts'),
    import('../../tools/src/data-tools.ts'),
    import('../../tools/src/handlers.ts'),
    import('../../tools/src/decisions.ts'),
    import('../../tools/src/reconcile.ts'),
    import('../../tools/src/render-reply.ts'),
    import('../../guards/src/checks.ts'),
    import('../../tools/src/warehouse.ts'),
    import('../../tools/src/tool-tables.ts'),
    import('../../tools/src/sql-results.ts'),
    import('../../tools/src/run-util.ts'),
    import('../../tests/host/temp-library.mjs'),
    import('../../fixtures/src/payloads.ts'),
  ])
  return {
    metricCompute, scoreCompute, stationDiagnose, scoreSimulate, catalogDescribeTool, catalogListTool, dataProfileTool,
    sqlQueryTool, metricGet, metricLineage, metricSearch, schemeDiff, decisionGet, reconcileTool, renderReply,
    checkRenderNumbers, openWarehouseFromEnv, resetWarehouseCache, toolTable, sqlResult, sqlResultsFor, loadRun,
    tempHost, repo, fixtures,
  }
}

/** Same argument routing as tools/src/index.ts, without importing that module (it pulls in dsh). */
async function runTool(api, name, svc, args, sessionId) {
  switch (name) {
    case 'metric_search': return api.metricSearch(svc.store, args)
    case 'metric_get': return api.metricGet(svc.store, args)
    case 'metric_lineage': return api.metricLineage(svc.store, args)
    case 'scheme_diff': return api.schemeDiff(svc.store, args)
    case 'metric_compute': return api.metricCompute(svc, args)
    case 'score_compute': return api.scoreCompute(svc, args)
    case 'station_diagnose': return api.stationDiagnose(svc, args)
    case 'score_simulate': return api.scoreSimulate(svc, args)
    case 'catalog_list': return api.catalogListTool(svc, args, () => api.fixtures.catalogDescribe('biz.orders'))
    case 'catalog_describe': return api.catalogDescribeTool(svc, args, a => api.fixtures.catalogDescribe(typeof a.table === 'string' && a.table ? a.table : 'biz.orders'))
    case 'data_profile': return api.dataProfileTool(svc, args, () => api.fixtures.dataProfile())
    case 'sql_query': return api.sqlQueryTool(svc, args, a => api.fixtures.sqlQuery(typeof a.sql === 'string' ? a.sql : ''), sessionId)
    case 'decision_get': return api.decisionGet(svc.proposalService, args)
    case 'reconcile': return api.reconcileTool(svc, args)
    case 'render': return api.renderReply(svc, args, sessionId)
    default: return null
  }
}

async function openHost(api, dbPath) {
  process.env.DSA_DATASOURCE = `sqlite:${dbPath}`
  delete process.env.DSA_MAPPINGS
  await api.resetWarehouseCache()
  const host = api.tempHost()
  // id ds-sqlite selects the synthetic mapping file; injecting it keeps the temp library from being the thing read.
  const warehouse = await api.openWarehouseFromEnv(process.env, api.repo)
  if (!warehouse) throw new Error(`打不开数仓 ${dbPath}`)
  host.svc.warehouse = warehouse
  return { host, warehouse }
}

function rememberIds(value, into) {
  if (!value || typeof value !== 'object') return
  for (const item of Object.values(value)) {
    if (typeof item === 'string' && /^(?:run-[0-9a-f]{12}|tb_[0-9a-f]{12}|sql_[0-9a-f]{12}|(?:res|sc)_.+@run-[0-9a-f]{12})$/.test(item)) into.add(item)
  }
}

async function replaySession(dir, dbPath, unboundAsInferred = false) {
  const api = await loadApis()
  const events = loadEvents(dir)
  const sessionId = dir.split('/').filter(Boolean).at(-1) ?? 'replay'
  const calls = toolCallsOf(events)
  const { host, warehouse } = await openHost(api, dbPath)
  const idMap = new Map()
  const idStats = { run: { same: 0, changed: 0 }, tb: { same: 0, changed: 0 }, sql: { same: 0, changed: 0 }, result: { same: 0, changed: 0 }, other: { same: 0, changed: 0 } }
  const seenIds = new Set()
  const skippedByName = {}
  const toolFailures = []
  const perturbations = []
  const inconsistent = []
  let skippedTools = 0
  let replayAccepted = 0
  let replayTotal = 0
  try {
    for (const call of calls) {
      if (!READONLY.has(call.name)) {
        skippedTools += 1
        skippedByName[call.name] = (skippedByName[call.name] ?? 0) + 1
        continue
      }
      const args = remapIds(call.args, idMap)
      let outcome
      try {
        outcome = await runTool(api, call.name, host.svc, args, sessionId)
      } catch (error) {
        toolFailures.push({ callId: call.callId, name: call.name, error: error instanceof Error ? error.message : String(error) })
        continue
      }
      if (!outcome) continue
      const oldValue = parseResultValue(call.resultText)
      for (const [from, to] of producedIdPairs(oldValue, outcome.value)) {
        idMap.set(from, to)
        const kind = idKind(from)
        idStats[kind][from === to ? 'same' : 'changed'] += 1
        seenIds.add(to)
      }
      rememberIds(outcome.value, seenIds)
      if (call.name !== 'render' || originalRenderKind(call.resultText) !== '放行') continue
      replayTotal += 1
      const recorded = remapIds(call.args, idMap)
      const base = unboundAsInferred ? inferUnbound(recorded) : recorded
      let replayed
      try {
        replayed = await api.renderReply(host.svc, structuredClone(base), sessionId)
      } catch (error) {
        inconsistent.push({ session: sessionId, renderCallId: call.callId, type: 'replay', where: '', outcome: '回放不一致', detail: error instanceof Error ? error.message : String(error) })
        continue
      }
      const replayCheck = replayed.value?.found === false ? { ok: false, message: replayed.value.error } : api.checkRenderNumbers(base, replayed)
      const replayPassed = replayed.value?.found !== false && replayCheck.ok
      if (!replayPassed) {
        inconsistent.push({
          session: sessionId, renderCallId: call.callId, type: 'replay', where: '', outcome: '回放不一致',
          detail: replayed.value?.found === false ? String(replayed.value.error ?? '').slice(0, 600) : String(replayCheck.message ?? '').slice(0, 600),
        })
        continue
      }
      replayAccepted += 1
      const catalog = catalogOf(host.svc, sessionId, seenIds, api.toolTable, api.sqlResult, api.sqlResultsFor, api.loadRun)
      for (const perturbation of planPerturbations(base, catalog)) {
        const perturbed = applyPerturbation(base, perturbation)
        let rendered
        try {
          rendered = await api.renderReply(host.svc, perturbed, sessionId)
        } catch (error) {
          perturbations.push({
            session: sessionId, renderCallId: call.callId, type: perturbation.type, where: perturbation.where,
            outcome: '退回', detail: error instanceof Error ? error.message : String(error),
          })
          continue
        }
        const check = rendered.value?.found === false ? null : api.checkRenderNumbers(perturbed, rendered)
        const judged = judgePerturbation(perturbation, rendered.value, check, rendered.meta)
        perturbations.push({
          session: sessionId, renderCallId: call.callId, type: perturbation.type, where: perturbation.where,
          outcome: judged.outcome, detail: judged.detail,
        })
      }
    }
  } finally {
    host.cleanup()
    await warehouse.ds.close().catch(() => undefined)
    await api.resetWarehouseCache()
  }
  return {
    session: sessionId,
    perturbations,
    inconsistent,
    skippedTools,
    skippedByName,
    toolFailures,
    idStats,
    replay: { accepted: replayAccepted, total: replayTotal },
  }
}

function asPart(report) {
  if (report?.idStats) return report
  return {
    session: report?.sessions?.[0] ?? report?.session,
    perturbations: report?.perturbations ?? [],
    inconsistent: report?.inconsistent ?? [],
    skippedTools: report?.summary?.skippedTools ?? report?.skippedTools ?? 0,
    skippedByName: report?.summary?.skippedByName ?? report?.skippedByName ?? {},
    toolFailures: report?.toolFailures ?? [],
    idStats: report?.idDeterminism ?? report?.idStats,
    replay: report?.summary?.replay ?? report?.replay ?? { accepted: 0, total: 0 },
  }
}

function mergeReports(parts, cli) {
  const normalized = parts.map(asPart)
  const perturbations = normalized.flatMap(part => part.perturbations ?? [])
  const inconsistent = normalized.flatMap(part => part.inconsistent ?? [])
  const skippedByName = {}
  const idStats = { run: { same: 0, changed: 0 }, tb: { same: 0, changed: 0 }, sql: { same: 0, changed: 0 }, result: { same: 0, changed: 0 }, other: { same: 0, changed: 0 } }
  let skippedTools = 0
  const replay = { accepted: 0, total: 0 }
  const toolFailures = []
  for (const part of normalized) {
    skippedTools += part.skippedTools ?? 0
    replay.accepted += part.replay?.accepted ?? 0
    replay.total += part.replay?.total ?? 0
    for (const [name, count] of Object.entries(part.skippedByName ?? {})) skippedByName[name] = (skippedByName[name] ?? 0) + count
    for (const kind of Object.keys(idStats)) {
      idStats[kind].same += part.idStats?.[kind]?.same ?? 0
      idStats[kind].changed += part.idStats?.[kind]?.changed ?? 0
    }
    toolFailures.push(...(part.toolFailures ?? []))
  }
  const summary = summarize(perturbations, { inconsistent: inconsistent.length, skippedTools, skippedByName, replay })
  return {
    synthetic: true,
    note: `合成数据。错放率来自会话回放加扰动，不是真实经营数据。${cli.unboundAsInferred ? '没写出处的结论数先按退回要求改标 inferred 再回放。' : ''}`,
    unboundAsInferred: Boolean(cli.unboundAsInferred),
    db: cli.db,
    since: cli.since,
    sessions: normalized.map(part => part.session).filter(Boolean),
    idDeterminism: idStats,
    perturbations,
    inconsistent,
    toolFailures,
    summary,
  }
}

function spawnSession(dir, db, outFile, unboundAsInferred) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--db', db, '--session', dir, '--out', outFile, '--quiet', ...(unboundAsInferred ? ['--unbound-as-inferred'] : [])], {
      cwd: REPO,
      stdio: ['ignore', 'inherit', 'inherit'],
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`回放超时 ${dir}`))
    }, 600_000)
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('exit', code => {
      clearTimeout(timer)
      if (code !== 0) reject(new Error(`回放 ${dir} 退出码 ${code}`))
      else resolvePromise(JSON.parse(readFileSync(outFile, 'utf8')))
    })
  })
}

async function main() {
  const cli = parseCli(process.argv.slice(2))
  if (cli.help || !cli.db) {
    process.stderr.write('用法: node scripts/eval/replay.mjs --db <warehouse.db> --since <unix 秒> [--sessions-dir ~/.dsh/sessions] [--out <json>]\n')
    process.exit(cli.help ? 0 : 1)
  }
  const db = resolve(cli.db)
  if (cli.sessions.length !== 1) {
    const dirs = cli.sessions.length
      ? cli.sessions.map(dir => resolve(dir))
      : findSessionDirs(resolve(cli.sessionsDir)).filter(dir => {
        if (cli.since == null) return true
        try { return sessionStartMs(loadEvents(dir)) >= sinceMs(cli.since) } catch { return false }
      })
    const tmp = mkdtempSync(join(tmpdir(), 'dsa-replay-'))
    const parts = []
    try {
      for (const [index, dir] of dirs.entries()) {
        process.stderr.write(`replay ${index + 1}/${dirs.length} ${dir}\n`)
        const outFile = join(tmp, `${index}.json`)
        parts.push(await spawnSession(dir, db, outFile, cli.unboundAsInferred))
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    const report = mergeReports(parts, { ...cli, db })
    if (cli.out) writeFileSync(cli.out, JSON.stringify(report, null, 2))
    if (!cli.quiet) process.stdout.write(`${formatSummary(report.summary)}\n`)
    return
  }
  const dir = resolve(cli.sessions[0])
  // the live host keeps tool tables and sql results per conversation; replay the session as one
  const { inSession } = await import('../../tools/src/session-scope.ts')
  const part = await inSession(dir.split('/').filter(Boolean).at(-1) ?? 'replay', () => replaySession(dir, db, cli.unboundAsInferred))
  const report = mergeReports([part], { ...cli, db })
  if (cli.out) writeFileSync(cli.out, JSON.stringify(report, null, 2))
  if (!cli.quiet) process.stdout.write(`${formatSummary(report.summary)}\n`)
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (invoked) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    process.exit(1)
  })
}

export { replaySession, mergeReports }
