// 对抗式合成数仓 v2 上重测三件工具（Phase 3.3，合成数据）：mapping_propose 命中率、data_profile 体检检出率、对账一致率。
// 数仓：scripts/synthetic/warehouse-v2.mjs（广州 60 站，排名区域与难度错开），answers 是标准答案（每个度量的表、列、SQL，
// 15 处脏数据）。官方结果不是引擎算的：用 Phase 3.2 只看方案原文写的广州复算 SQL（data/independent/<期间>/广州/）在
// v2 真值的材料包上跑出来，与引擎去相关。
// 1. mapping_propose：映射清空，问 37 个度量，第一候选 / 前三候选命中答案的表和列的比例；命中的草案按站点编码取数是否等于真值。
// 2. data_profile（按期间的体检）：映射用答案的表列（事实表只能用代理键 station_sk 作 keyColumn，加载器写不了关联），
//    每类脏数据看应报它的检查项是否报了、报到表或站点上；没对上任何脏数据的报警记为误报。
// 3. 对账：引擎在 v2 真值上的结果、以及按 mapping_propose 草案经 buildCityInput 取数的结果，各与复算官方结果比。
// 用法：node scripts/verify/warehouse-v2-eval.mjs [--period 2026-10] [--check]   结果写 data/independent/<期间>/warehouse-v2.json
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCityInput, openDataSource } from '../../datasource/src/index.ts'
import { runCity } from '../../engine/src/index.ts'
import { parseOfficial, reconcile } from '../../engine/src/reconcile.ts'
import { batchHealth } from '../../tools/src/data-tools.ts'
import { mappingPropose } from '../../tools/src/mapping-propose.ts'
import { tempHost } from '../../tests/host/temp-library.mjs'
import { toCsv } from '../synthetic/official.mjs'
import { generateWarehouseV2, withComments } from '../synthetic/warehouse-v2-truth.mjs'
import { engineSide, runRecompute, sqlDirOf } from './independent-compare.mjs'
import { writePack } from './independent-pack.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const CITY = '广州'
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null)

/** Which 体检 check is meant to report a kind of dirt; null: no check covers it (a mapping difficulty, not batch health). */
export const HEALTH_CHECK = {
  outside_period: '期间外数据', period_window: '期间外数据', null_values: '空值',
  deactivated_station: '名单外站点', foreign_city: '名单外站点', partial_period: '站点缺天',
  duplicate_rows: '重复行', late_correction: '重复行', surrogate_key: '站点键', renamed_station: null,
  coded_field: null, long_table: null, unit_trap: null,
}
// checks that are about the mapping file or the data's label, not the data itself
const INFO = new Set(['数据性质', '映射验证', '字段映射'])

/** Mapping rows from the answers: one table and column per measure, keyed by the fact table's own key. */
export function answerMappings(answers) {
  const dateOf = { dwd_station_daily_kpi: 'biz_dt', dwd_station_att_daily: 'biz_dt', dwd_station_salary_ticket: 'close_dt' }
  const verified = { verification: { state: 'verified' }, state: 'verified' }
  const time = table => (dateOf[table] ? { dateColumn: dateOf[table] } : { monthColumn: 'stat_mth' })
  const rows = [{ kind: 'entity', target: 'station', sql: answers.entity.sql, ...verified }]
  // a measure the rules also read by day comes from the daily table (filtered by its kpi_cd); long-table measures by kpi_cd
  const codeOf = sql => /kpi_cd = '(\w+)'/.exec(sql ?? '')?.[1] ?? null
  for (const [id, a] of Object.entries(answers.measures)) {
    const daily = codeOf(answers.daily?.[id]?.sql)
    if (daily) { rows.push({ kind: 'measure', target: id, table: 'dwd_station_daily_kpi', keyColumn: 'station_sk', dateColumn: 'biz_dt', value: 'sum("kpi_val")', filter: `"kpi_cd" = '${daily}'`, ...verified }); continue }
    const long = a.table === 'dws_station_kpi_long' ? codeOf(a.sql) : null
    rows.push({ kind: 'measure', target: id, table: a.table, keyColumn: 'station_sk', ...time(a.table), value: `sum("${a.column}")`, ...(long ? { filter: `"kpi_cd" = '${long}'` } : {}), ...verified })
  }
  rows.push({ kind: 'fact', target: 'previousGrade', period: 'previous', table: 'dws_station_rating_mth', keyColumn: 'station_sk', monthColumn: 'stat_mth', value: 'max("grade_cd")', ...verified })
  return rows
}

/** Mapping rows that are the answers' whole queries (joins to the station dimension included): the loader's `sql` rows. */
export function answerSqlMappings(answers) {
  const verified = { verification: { state: 'verified' }, state: 'verified' }
  const rows = [{ kind: 'entity', target: 'station', sql: answers.entity.sql, ...verified }]
  for (const [id, a] of Object.entries(answers.measures)) rows.push({ kind: 'measure', target: id, table: a.table, sql: a.sql, ...(answers.daily?.[id] ? { dailySql: answers.daily[id].sql } : {}), ...verified })
  for (const [key, a] of Object.entries(answers.params ?? {})) {
    const at = key.indexOf('.')
    rows.push({ kind: 'param', target: key, rule: key.slice(0, at), name: key.slice(at + 1), table: a.table, sql: a.sql, ...verified })
  }
  if (answers.facts?.previousGrade) rows.push({ kind: 'fact', target: 'previousGrade', period: 'previous', sql: answers.facts.previousGrade.sql, ...verified })
  return rows
}

/** Values of a built input that differ from the truth (measures, params, last month, days), and stations missing. */
export function inputDiff(input, truth) {
  const got = new Map(input.stations.map(s => [s.id, s]))
  const off = (a, b) => a == null || Math.abs(Number(a) - Number(b)) > 0.0051
  let values = 0, differing = 0, missingStations = 0
  for (const st of truth.stations) {
    const b = got.get(st.id)
    if (!b) { missingStations++; continue }
    const pairs = [
      ...Object.entries(st.measures).map(([k, v]) => [b.measures?.[k], v]),
      ...Object.entries(st.params ?? {}).flatMap(([r, ps]) => Object.entries(ps).map(([p, v]) => [b.params?.[r]?.[p], v])),
      ...Object.entries(st.previous?.measures ?? {}).map(([k, v]) => [b.previous?.measures?.[k], v]),
      ...(st.days ?? []).flatMap(d => Object.entries(d.measures).map(([k, v]) => [b.days?.find(x => x.date === d.date)?.measures?.[k], v])),
    ]
    for (const [a, v] of pairs) { if (v == null) continue; values++; if (off(a, v)) differing++ }
  }
  return { values, differing, missingStations, extraStations: input.stations.filter(s => !truth.stations.some(t => t.id === s.id)).length }
}

/** Health checks against the dirt list: per dirt entry whether its check reported it, and the alarms nothing explains. */
export function healthScore(checks, dirt) {
  const alarms = checks.filter(c => c.state !== 'pass' && !INFO.has(c.name))
  const explained = new Set()
  const entries = dirt.map(d => {
    const name = HEALTH_CHECK[d.kind] ?? null
    const check = name ? alarms.find(c => c.name === name) : null
    const text = String(check?.detail ?? '')
    // a dirt that is about which stations count has to name one of them; the others are reported on their table
    const byStation = ['deactivated_station', 'foreign_city', 'renamed_station', 'partial_period'].includes(d.kind) && d.stations?.length
    const hit = !!check && (byStation ? d.stations.some(s => text.includes(s)) : text.includes(d.table))
    if (hit) explained.add(check.name)
    return { kind: d.kind, table: d.table, check: name, detected: hit }
  })
  const covered = entries.filter(e => e.check)
  return {
    entries,
    covered: covered.length, detected: covered.filter(e => e.detected).length, rate: pct(covered.filter(e => e.detected).length, covered.length),
    falseAlarms: alarms.filter(c => !explained.has(c.name)).map(c => ({ name: c.name, detail: String(c.detail).slice(0, 160) })),
  }
}

function officialOf(rows) {
  return parseOfficial(toCsv([...rows].map(([station, r]) => ({ station, name: '', total: r.total ?? '', grade: r.grade ?? '', bonus: r.bonus ?? 0, penalty: r.penalty ?? 0 }))))
}

function agreement(lib, input, official) {
  const result = runCity(structuredClone(lib), structuredClone(input))
  const report = reconcile({ result, official, tolerance: 0.05 })
  return { stations: report.stations, compared: report.compared, agreed: report.agreed, rate: pct(report.agreed, report.stations), byField: report.byField, byCause: report.byCause, ambiguous: report.ambiguous }
}

/** mapping_propose for every answer measure, with only the station list mapped: hits against the answers' table and column. */
async function proposeOn(host, ds, answers, truth, ids, params) {
  host.svc.warehouse = { id: 'ds-v2', label: '合成数仓 v2', synthetic: true, ds, mappings: [{ kind: 'entity', target: 'station', sql: answers.entity.sql }], mappingsPath: '', inputs: new Map(), buildCityInput: async () => { throw new Error('mapping_propose 不应按映射取数') } }
  const proposed = (await mappingPropose(host.svc, { measures: ids, city: CITY, period: params.period })).value
  const byId = new Map((proposed.proposals ?? []).map(p => [p.id, p]))
  let top1 = 0, top3 = 0, draftRight = 0, joined = 0
  const misses = []
  for (const id of ids) {
    const a = answers.measures[id], p = byId.get(id)
    const cands = p?.found ? p.candidates ?? [] : []
    const at = cands.findIndex(c => c.table === a.table && c.column === a.column)
    if (at === 0) top1++
    if (at >= 0 && at < 3) top3++
    if (p?.draft?.sql) joined++
    if (at === 0 && p.sql) {
      const got = new Map((await ds.query(p.sql, params, { maxRows: 1000 })).rows.map(r => [String(r.key), Number(r.value)]))
      if (truth.stations.every(st => st.measures[id] == null || Math.abs((got.get(st.id) ?? NaN) - st.measures[id]) < 0.01)) draftRight++
    }
    if (at !== 0) misses.push(`${id}：答案 ${a.table}.${a.column}，第一候选 ${cands[0] ? `${cands[0].table}.${cands[0].column}` : '无'}`)
  }
  const propose = {
    measures: ids.length, top1, top3, top1Rate: pct(top1, ids.length), top3Rate: pct(top3, ids.length), draftRight, joinedDrafts: joined,
    error: proposed.found === false ? String(proposed.error ?? '').slice(0, 200) : null, misses,
  }
  return { propose, byId }
}

export async function evaluateV2(period = '2026-10') {
  const work = mkdtempSync(join(tmpdir(), 'dsa-v2-eval-'))
  const db = join(work, 'v2.db')
  const host = tempHost()
  let ds, dsc
  try {
    const { truth, tables, answers } = await generateWarehouseV2(db, { city: CITY, period })
    ds = openDataSource({ id: 'ds-v2', driver: 'sqlite', path: db, label: '合成数仓 v2' })
    const entry = JSON.parse(readFileSync(join(REPO, 'data/library/index.json'), 'utf8')).find(e => e.period === period && e.scope.values.includes(CITY))
    const lib = JSON.parse(readFileSync(join(REPO, 'data/library', entry.dir, 'library.json'), 'utf8'))
    const ids = Object.keys(answers.measures)
    const params = { city: CITY, from: `${period}-01`, to: `${period}-31`, period }

    // 1. mapping_propose with only the station list mapped, on the bare warehouse and on a copy with column comments
    const { propose, byId } = await proposeOn(host, ds, answers, truth, ids, params)
    const commentedDb = join(work, 'v2-comments.db')
    await withComments(db, commentedDb, JSON.parse(readFileSync(join(REPO, 'scripts/synthetic/comments-v2.json'), 'utf8')))
    dsc = openDataSource({ id: 'ds-v2c', driver: 'sqlite', path: commentedDb, label: '合成数仓 v2（带列注释）' })
    const withCommentsResult = await proposeOn(host, dsc, answers, truth, ids, params)
    propose.withComments = withCommentsResult.propose

    // 2. batch health with the answers' tables and columns
    const mappings = answerMappings(answers)
    const health = (await batchHealth({ id: 'ds-v2', label: '合成数仓 v2', synthetic: true, ds, mappings, mappingsPath: '', inputs: new Map() }, { period, city: CITY }, host.svc.store)).meta
    const profile = healthScore(health.checks, answers.dirt)
    // the same check with the answers' whole queries as mappings: the dirt is handled inside them
    const sqlHealth = (await batchHealth({ id: 'ds-v2', label: '合成数仓 v2', synthetic: true, ds, mappings: answerSqlMappings(answers), mappingsPath: '', inputs: new Map() }, { period, city: CITY }, host.svc.store)).meta
    profile.withAnswerSql = sqlHealth.checks.filter(c => !INFO.has(c.name)).map(c => ({ name: c.name, state: c.state }))

    // 3. official results from the independent recompute on a pack of the v2 truth, reconciled
    const pack = join(work, 'pack')
    writePack(pack, { dir: entry.dir, lib, input: truth })
    for (const f of ['recompute.sql', 'grades.sql']) copyFileSync(join(sqlDirOf(period, CITY), f), join(pack, f))
    const official = officialOf(runRecompute(pack))
    const oracle = agreement(lib, { ...truth, versionId: entry.versionId }, official)
    const drafts = [...byId.values()].filter(p => p.found && p.draft).map(p => p.draft)
    let fromProposals
    try {
      const built = await buildCityInput({ ds, mappings: [mappings[0], ...drafts], lib, city: CITY, period, synthetic: true })
      fromProposals = { ...agreement(lib, built.input, official), drafts: drafts.length, missing: built.report.missing.length }
    } catch (e) { fromProposals = { drafts: drafts.length, error: String(e.message).slice(0, 200), rate: 0 } }
    // the commented copy: its drafts (joined to the station dimension where needed), straight into buildCityInput
    const commentedDrafts = [...withCommentsResult.byId.values()].filter(p => p.found && p.draft).map(p => p.draft)
    // a draft read from a monthly table cannot serve a measure the rules read by day: the build refuses the whole city,
    // so it is noted and the build is retried without those drafts (their measures go missing)
    let fromProposalsWithComments
    const refused = []
    for (let tries = 0; tries < 10 && !fromProposalsWithComments; tries++) {
      const usable = commentedDrafts.filter(d => !refused.includes(d.target))
      try {
        const built = await buildCityInput({ ds: dsc, mappings: [mappings[0], ...usable], lib, city: CITY, period, synthetic: true })
        fromProposalsWithComments = { ...agreement(lib, built.input, official), drafts: commentedDrafts.length, usedDrafts: usable.length, refused: [...refused], missing: built.report.missing.length, input: inputDiff(built.input, truth) }
      } catch (e) {
        const id = /按日度量 (\w+) 没有/.exec(String(e.message))?.[1]
        if (!id) { fromProposalsWithComments = { drafts: commentedDrafts.length, error: String(e.message).slice(0, 200), rate: 0 }; break }
        refused.push(id)
      }
    }
    let fromAnswers
    try {
      const built = await buildCityInput({ ds, mappings, lib, city: CITY, period, synthetic: true })
      fromAnswers = { ...agreement(lib, built.input, official), missing: built.report.missing.length }
    } catch (e) { fromAnswers = { error: String(e.message).slice(0, 200), rate: 0 } }
    let fromAnswerSql
    try {
      const built = await buildCityInput({ ds, mappings: answerSqlMappings(answers), lib, city: CITY, period, synthetic: true })
      // the engine on this input against the engine on the truth: what the mapping alone changes
      const asOfficial = officialOf(new Map(engineSide(lib, { ...truth, versionId: entry.versionId })))
      fromAnswerSql = { ...agreement(lib, built.input, official), missing: built.report.missing.length, input: inputDiff(built.input, truth), sameAsTruthInput: agreement(lib, built.input, asOfficial).agreed }
    } catch (e) { fromAnswerSql = { error: String(e.message).slice(0, 200), rate: 0 } }

    return {
      period, city: CITY,
      note: '合成数据：对抗式合成数仓 v2（排名区域与站点难度错开）上的工具重测；官方结果是只看方案原文的独立复算（Phase 3.2 广州复算 SQL）在 v2 真值上算出的，不是引擎',
      warehouse: { tables, dirt: answers.dirt.length, stations: truth.stations.length },
      regionsApart: truth.stations.every(st => !st.group['排名区域'].endsWith(`-${st.group['站点难度']}`)),
      propose, profile,
      reconcile: { oracle, fromProposals, fromProposalsWithComments, fromAnswerColumns: fromAnswers, fromAnswerSql },
    }
  } finally {
    if (ds) await ds.close()
    if (dsc) await dsc.close()
    host.cleanup()
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const k = args.indexOf('--period')
  const period = k >= 0 ? args[k + 1] : '2026-10'
  const file = join(REPO, 'data/independent', period, 'warehouse-v2.json')
  const out = await evaluateV2(period)
  const text = `${JSON.stringify(out, null, 2)}\n`
  const { propose: p, profile: h, reconcile: r } = out
  const c = p.withComments
  console.log(`mapping_propose（带列注释）：第一候选 ${c.top1}/${c.measures}（${c.top1Rate}%），前三 ${c.top3}/${c.measures}（${c.top3Rate}%），草案取数正确 ${c.draftRight}，关联维表的草案 ${c.joinedDrafts}`)
  console.log(`mapping_propose：第一候选 ${p.top1}/${p.measures}（${p.top1Rate}%），前三 ${p.top3}/${p.measures}（${p.top3Rate}%），草案取数正确 ${p.draftRight}${p.error ? `；${p.error.slice(0, 80)}…` : ''}`)
  console.log(`data_profile：体检该报的 ${h.covered} 处报出 ${h.detected}（${h.rate}%），误报 ${h.falseAlarms.length} 项：${h.falseAlarms.map(a => a.name).join('、') || '无'}；映射换成答案整段 SQL 后报警 ${h.withAnswerSql.filter(c => c.state !== 'pass').map(c => c.name).join('、') || '无'}`)
  console.log(`对账（合成数据）：真值输入 ${r.oracle.agreed}/${r.oracle.stations}（${r.oracle.rate}%）；提案取数 ${r.fromProposals.agreed ?? 0}/${r.fromProposals.stations ?? 60}（${r.fromProposals.rate}%）；带列注释的提案取数 ${r.fromProposalsWithComments.agreed ?? 0}/${r.fromProposalsWithComments.stations ?? 60}（${r.fromProposalsWithComments.refused?.length ? `${r.fromProposalsWithComments.refused.join('、')} 的草案缺按日查询、按日读不了而去掉；` : ''}缺值 ${r.fromProposalsWithComments.missing ?? '—'}，与真值不同的值 ${r.fromProposalsWithComments.input?.differing ?? '—'}/${r.fromProposalsWithComments.input?.values ?? '—'}${r.fromProposalsWithComments.error ? `，${r.fromProposalsWithComments.error}` : ''}）；答案表列取数 ${r.fromAnswerColumns.agreed ?? 0}/${r.fromAnswerColumns.stations ?? 60}（${r.fromAnswerColumns.rate}%）；答案整段 SQL 取数 ${r.fromAnswerSql.agreed ?? 0}/${r.fromAnswerSql.stations ?? 60}（${r.fromAnswerSql.rate}%，与真值不同的值 ${r.fromAnswerSql.input?.differing ?? '—'}/${r.fromAnswerSql.input?.values ?? '—'}，与真值输入的引擎结果一致 ${r.fromAnswerSql.sameAsTruthInput ?? 0} 站${r.fromAnswerSql.error ? `，${r.fromAnswerSql.error}` : ''}）`)
  if (args.includes('--check')) {
    const stale = !existsSync(file) || readFileSync(file, 'utf8') !== text
    if (stale) console.log(`${file} 过期，重跑 node scripts/verify/warehouse-v2-eval.mjs --period ${period}`)
    process.exit(stale ? 1 : 0)
  }
  writeFileSync(file, text)
}
