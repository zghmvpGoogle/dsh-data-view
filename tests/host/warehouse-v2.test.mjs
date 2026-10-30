// 对抗式合成数仓 v2（Phase 3.3，合成数据）：答案 SQL 取数与真值逐站一致、排名区域与难度错开、脏数据清单齐全；
// 工具重测结果 data/independent/2026-10/warehouse-v2.json 与当前代码一致。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'
import { generateWarehouseV2 } from '../../scripts/synthetic/warehouse-v2-truth.mjs'
import { REPO } from './temp-library.mjs'

const CUR = { city: '广州', from: '2026-10-01', to: '2026-10-31', period: '2026-10' }
const PREV = { city: '广州', from: '2026-09-01', to: '2026-09-30', period: '2026-09' }
const KINDS = ['duplicate_rows', 'outside_period', 'late_correction', 'renamed_station', 'deactivated_station', 'foreign_city', 'null_values', 'unit_trap', 'coded_field', 'surrogate_key', 'long_table']

describe('合成数仓 v2', { timeout: 300_000 }, () => {
  let dir, db, truth, tables, answers
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsa-v2-'))
    ;({ truth, tables, answers } = await generateWarehouseV2(join(dir, 'v2.db')))
    db = new DatabaseSync(join(dir, 'v2.db'), { readOnly: true })
  })
  after(() => { db?.close(); rmSync(dir, { recursive: true, force: true }) })

  const query = (sql, params) => {
    const names = [...new Set([...sql.matchAll(/\{(\w+)\}/g)].map(m => m[1]))]
    return db.prepare(sql.replace(/\{(\w+)\}/g, ':$1')).all(Object.fromEntries(names.map(n => [n, params[n]])))
  }
  const byKey = rows => new Map(rows.map(r => [String(r.key), r.value]))
  const close = (a, b) => a != null && Math.abs(Number(a) - Number(b)) <= 0.0051

  test('排名区域字母永远不等于站点难度', () => {
    assert.equal(truth.stations.length, 60)
    for (const st of truth.stations) assert.notEqual(st.group['排名区域'].split('-').pop(), st.group['站点难度'], st.id)
  })

  test('站点实体、本月与上月度量、下发目标、上月评级的答案 SQL 与真值一致', () => {
    const ent = new Map(query(answers.entity.sql, CUR).map(r => [String(r.key), r]))
    assert.equal(ent.size, truth.stations.length)
    for (const st of truth.stations) {
      const r = ent.get(st.id)
      assert.equal(r?.name, st.name, st.id)
      for (const [k, v] of Object.entries(st.group)) assert.equal(r[k], v, `${st.id} ${k}`)
    }
    const bad = []
    for (const [id, a] of Object.entries(answers.measures)) {
      const got = byKey(query(a.sql, CUR))
      for (const st of truth.stations) if (st.measures[id] != null && !close(got.get(st.id), st.measures[id])) bad.push(`${id} ${st.id}`)
    }
    for (const [id, a] of Object.entries(answers.previous)) {
      const got = byKey(query(a.sql, PREV))
      for (const st of truth.stations) if (st.previous?.measures?.[id] != null && !close(got.get(st.id), st.previous.measures[id])) bad.push(`上月 ${id} ${st.id}`)
    }
    for (const st of truth.stations) for (const [rule, ps] of Object.entries(st.params ?? {})) for (const [p, v] of Object.entries(ps)) {
      if (!close(byKey(query(answers.params[`${rule}.${p}`].sql, CUR)).get(st.id), v)) bad.push(`目标 ${rule}.${p} ${st.id}`)
    }
    const grades = byKey(query(answers.facts.previousGrade.sql, PREV))
    for (const st of truth.stations) if ((st.facts?.previousGrade ?? undefined) !== (grades.get(st.id) ?? undefined)) bad.push(`上月评级 ${st.id}`)
    assert.deepEqual(bad.slice(0, 10), [])
  })

  test('逐日答案 SQL 去掉重复行和旧版本后与真值一致', () => {
    const bad = []
    for (const [id, a] of Object.entries(answers.daily)) {
      const got = new Map(query(a.sql, CUR).map(r => [`${r.key}|${r.date}`, r.value]))
      for (const st of truth.stations) for (const d of st.days ?? []) {
        if (d.measures[id] !== undefined && !close(got.get(`${st.id}|${d.date}`) ?? 0, d.measures[id])) bad.push(`${id} ${st.id} ${d.date}`)
      }
    }
    assert.deepEqual(bad.slice(0, 10), [])
  })

  test('脏数据清单覆盖 11 类且都落在真实存在的表上', () => {
    for (const k of KINDS) assert.ok(answers.dirt.some(d => d.kind === k), k)
    for (const d of answers.dirt) assert.ok(d.table in tables, `${d.kind} ${d.table}`)
    assert.equal(Object.keys(tables).length, 12)
  })

  test('工具重测结果 warehouse-v2.json 与当前代码一致', () => {
    const r = spawnSync(process.execPath, [join(REPO, 'scripts/verify/warehouse-v2-eval.mjs'), '--check'], { encoding: 'utf8', cwd: REPO })
    assert.equal(r.status, 0, r.stdout + r.stderr)
  })

  test('mapping_propose：带列注释时按取值认站点列、关联站点维表，命中多于不带注释；草案取数正确的不多于命中的', () => {
    const { propose } = JSON.parse(readFileSync(join(REPO, 'data/independent/2026-10/warehouse-v2.json'), 'utf8'))
    assert.ok(propose.withComments.top1 > propose.top1)
    assert.ok(propose.withComments.joinedDrafts > 0)
    assert.ok(propose.withComments.draftRight <= propose.withComments.top1)
  })

  test('按答案整段 SQL 映射取数，输入与真值一致，引擎结果与真值输入逐站相同', () => {
    const { fromAnswerSql } = JSON.parse(readFileSync(join(REPO, 'data/independent/2026-10/warehouse-v2.json'), 'utf8')).reconcile
    assert.equal(fromAnswerSql.missing, 0)
    assert.equal(fromAnswerSql.input.differing, 0)
    assert.ok(fromAnswerSql.input.values > 6000)
    assert.equal(fromAnswerSql.sameAsTruthInput, 60)
  })
})
