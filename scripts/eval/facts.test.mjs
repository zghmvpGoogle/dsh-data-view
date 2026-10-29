// The facts script must be repeatable and agree with a direct read of the warehouse.
// The warehouse is generated the same way as the backtest (60 stations, seed 20261018), then official.mjs
// writes an unplanted settlement. Two script runs have to be byte-identical.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const FACTS = join(REPO, 'scripts/eval/facts.mjs')
const WAREHOUSE = join(REPO, 'scripts/synthetic/warehouse.mjs')
const OFFICIAL = join(REPO, 'scripts/synthetic/official.mjs')
const QUESTIONS = JSON.parse(readFileSync(join(REPO, 'tests/eval/2026-10/questions.json'), 'utf8'))
const LIBRARY = join(REPO, 'data/library/2026-10/广州/library.json')

function run(script, args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: REPO })
}

function fact(doc, id, key) {
  const found = doc[id].facts.find(item => item.key === key)
  assert.ok(found, `${id} 没有事实 ${key}`)
  return found
}

describe('评测关键事实', { timeout: 300_000 }, () => {
  test('27 题格式合规，两次运行逐字节相同，三条事实与独立 SQL 一致', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsa-facts-'))
    const before = readFileSync(LIBRARY)
    try {
      const generated = run(WAREHOUSE, [dir, '--city', '广州', '--period', '2026-10', '--stations', '60', '--seed', '20261018'])
      assert.equal(generated.status, 0, generated.stderr)
      const official = run(OFFICIAL, [dir, '--city', '广州', '--period', '2026-10'])
      assert.equal(official.status, 0, official.stderr)
      const db = join(dir, 'warehouse.db')
      const csv = join(dir, 'official.csv')
      const out1 = join(dir, 'facts-1.json')
      const out2 = join(dir, 'facts-2.json')
      const first = run(FACTS, ['--db', db, '--official', csv, '--out', out1])
      assert.equal(first.status, 0, first.stdout + first.stderr)
      const second = run(FACTS, ['--db', db, '--official', csv, '--out', out2])
      assert.equal(second.status, 0, second.stdout + second.stderr)
      const text1 = readFileSync(out1, 'utf8')
      const text2 = readFileSync(out2, 'utf8')
      assert.equal(text1, text2)
      assert.equal(readFileSync(LIBRARY).equals(before), true, '事实脚本不能改真实指标库')

      const doc = JSON.parse(text1)
      assert.deepEqual(Object.keys(doc), QUESTIONS.map(question => question.id))
      for (const id of Object.keys(doc)) {
        const row = doc[id]
        assert.equal(row.computedAt, '2026-10 合成数仓')
        assert.equal(typeof row.source, 'string')
        assert.ok(row.source.trim().length > 0)
        assert.ok(Array.isArray(row.facts))
        for (const item of row.facts) {
          assert.equal(typeof item.key, 'string')
          assert.ok(item.key.length > 0)
          if (item.type === 'number') {
            assert.equal(typeof item.value, 'number')
            assert.ok(Number.isFinite(item.value))
            assert.equal(Number.isInteger(item.decimals), true)
            assert.ok(item.decimals >= 0)
            if ('percent' in item) assert.equal(item.percent, true)
          } else if (item.type === 'text') {
            assert.equal(typeof item.value, 'string')
            assert.ok(item.value.length > 0)
          } else if (item.type === 'stations' || item.type === 'ordered') {
            assert.ok(Array.isArray(item.values))
            assert.ok(item.values.every(value => typeof value === 'string' && value.length > 0))
          } else {
            assert.fail(`${id} 未知事实类型 ${item.type}`)
          }
        }
      }
      for (const id of ['h06', 'h10', 'h13', 'h14', 'h17', 'h18']) assert.equal(doc[id].facts.length, 0)

      const sql = new DatabaseSync(db, { readOnly: true })
      const ratio = sql.prepare(`
        select sum(o."超时单量") * 1.0 / sum(o."推配单量") as ratio
        from "report_灯塔_订单_站点" o
        join "base_站点" s on s."站点ID" = o."站点ID"
        where s."城市ID" = 'C001' and s."停用时间" is null and s."排名区域" = '广州-A'
          and o."日期" >= '2026-10-01' and o."日期" <= '2026-10-31'
      `).get()
      const ratioFact = fact(doc, 'sql', '广州-A 超时单量占推配单量')
      assert.equal(ratioFact.type, 'number')
      assert.equal(ratioFact.percent, true)
      assert.equal(ratioFact.decimals, 3)
      assert.ok(Math.abs(ratioFact.value - ratio.ratio) < 1e-12)

      const salary = sql.prepare(`
        select sum(c."薪资工单无效关单次数") as n
        from "report_客诉工单" c
        join "base_站点" s on s."站点ID" = c."站点ID"
        where s."城市ID" = 'C001' and s."停用时间" is null and s."站点难度" = 'A'
          and c."日期" >= '2026-10-01' and c."日期" <= '2026-10-31'
      `).get()
      const salaryFact = fact(doc, 'h16', '站点难度A 薪资工单无效关单次数')
      assert.equal(salaryFact.value, Number(salary.n))

      const over = sql.prepare(`
        select s."站点名称" as name
        from "base_站点" s
        join (
          select "站点ID" as id, sum("配送完成单量") as done, sum("推配单量") as pushed
          from "report_灯塔_订单_站点"
          where "日期" >= '2026-10-01' and "日期" <= '2026-10-31'
          group by "站点ID"
        ) o on o.id = s."站点ID"
        where s."城市ID" = 'C001' and s."停用时间" is null and o.done > o.pushed
        order by s."站点ID"
      `).all().map(row => row.name)
      const overFact = fact(doc, 'h05', '配送完成单量大于推配单量的站点')
      assert.deepEqual(overFact.values, over)
      sql.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
