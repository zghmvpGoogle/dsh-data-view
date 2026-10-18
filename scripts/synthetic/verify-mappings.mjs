// Verify fixtures/synthetic/mappings.json against a fixed-seed synthetic warehouse and write verification back.
// `at` is the assessment period, not the wall clock, so a second run does not change the file.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDataSource } from '../../datasource/src/index.ts'
import { measureSql, windowFor } from '../../datasource/src/loader.ts'
import { generateWarehouse } from './warehouse.mjs'

const SEED = 20261018
const PERIOD = '2026-10'
const CITY = '广州'
const STATIONS = 60
const AT = '2026-10'
const DATASET = 'synthetic-warehouse'
const TOL = 1e-9
const MAX_ROWS = 1_000_000

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const mappingsPath = join(root, 'fixtures/synthetic/mappings.json')

function pad(n) {
  return String(n).padStart(2, '0')
}

function periodRange(period) {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match) throw new Error(`bad period ${period}`)
  const year = Number(match[1])
  const month = Number(match[2])
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const prevEnd = new Date(Date.UTC(year, month - 1, 0))
  const prevPeriod = `${prevEnd.getUTCFullYear()}-${pad(prevEnd.getUTCMonth() + 1)}`
  return {
    from: `${year}-${pad(month)}-01`,
    to: `${year}-${pad(month)}-${pad(dim)}`,
    prevFrom: `${prevPeriod}-01`,
    prevTo: `${prevPeriod}-${pad(prevEnd.getUTCDate())}`,
    prevPeriod,
  }
}

function near(actual, expected) {
  if (typeof expected === 'number') {
    if (typeof actual !== 'number' || !Number.isFinite(actual)) return false
    if (Number.isInteger(expected)) return actual === expected
    return Math.abs(actual - expected) <= TOL
  }
  return actual === expected
}

function sampleOf(rows, valueOf) {
  return rows
    .map(row => [row.key == null ? null : String(row.key), valueOf(row)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, 20)
}

function verification(ok, rows, nulls, sample) {
  return {
    state: ok ? 'verified' : 'failed',
    dataset: DATASET,
    seed: SEED,
    at: AT,
    rows,
    nulls,
    sample,
    matchesTruth: ok,
  }
}

async function query(ds, sql, params) {
  const result = await ds.query(sql, params, { maxRows: MAX_ROWS })
  if (result.truncated) throw new Error(`查询被截断：${sql}`)
  return result.rows
}

function bindFor(row, current, previous) {
  return row.period === 'previous' ? previous : current
}

async function verifyEntity(ds, row, truth, current) {
  const rows = await query(ds, row.sql, current)
  const byKey = new Map(rows.map(hit => [hit.key == null ? null : String(hit.key), hit]))
  const reasons = []
  if (byKey.size !== truth.stations.length) reasons.push(`站点数 ${byKey.size} != ${truth.stations.length}`)
  for (const station of truth.stations) {
    const got = byKey.get(station.id)
    if (!got) {
      reasons.push(`缺少 ${station.id}`)
      continue
    }
    if (got.name !== station.name) reasons.push(`${station.id} 名称 ${got.name} != ${station.name}`)
    for (const col of ['站点难度', '新老城', '站点类型', '排名区域']) {
      if (got[col] !== station.group[col]) reasons.push(`${station.id} ${col} ${got[col]} != ${station.group[col]}`)
    }
    const opened = got.opened == null ? null : String(got.opened)
    if (station.facts?.newStationFirstDate) {
      if (opened !== station.facts.newStationFirstDate) reasons.push(`${station.id} 开站 ${opened} != ${station.facts.newStationFirstDate}`)
    } else if (!(opened < current.from)) {
      reasons.push(`${station.id} 开站 ${opened} 不在月初之前`)
    }
  }
  for (const key of byKey.keys()) {
    if (!truth.stations.some(station => station.id === key)) reasons.push(`多余站点 ${key}`)
  }
  const nulls = rows.filter(hit => hit.key == null || hit.name == null).length
  return { verification: verification(reasons.length === 0, rows.length, nulls, sampleOf(rows, hit => hit.name ?? null)), reasons }
}

async function verifyValue(ds, row, truth, params, expectedOf) {
  const rows = await query(ds, measureSql(row, { daily: false }), { ...params, ...windowFor(row, params) })
  const byKey = new Map(rows.map(hit => [hit.key == null ? null : String(hit.key), hit.value]))
  const reasons = []
  for (const station of truth.stations) {
    const actual = byKey.has(station.id) ? byKey.get(station.id) : null
    const expected = expectedOf(station)
    if (expected == null) {
      if (actual != null) reasons.push(`${station.id} 多出 ${actual}`)
      continue
    }
    if (!near(actual, expected)) reasons.push(`${station.id} ${actual} != ${expected}`)
  }
  const nulls = rows.filter(hit => hit.value == null).length
  return { verification: verification(reasons.length === 0, rows.length, nulls, sampleOf(rows, hit => hit.value ?? null)), reasons }
}

async function verifyRow(ds, row, truth, current, previous) {
  if (row.kind === 'entity') return verifyEntity(ds, row, truth, current)
  const params = bindFor(row, current, previous)
  if (row.kind === 'measure') {
    return verifyValue(ds, row, truth, params, station => station.measures[row.target])
  }
  if (row.kind === 'param') {
    return verifyValue(ds, row, truth, params, station => station.params?.[row.rule]?.[row.name])
  }
  if (row.kind === 'fact') {
    return verifyValue(ds, row, truth, params, station => station.facts?.[row.target] ?? null)
  }
  return { verification: verification(false, 0, 0, []), reasons: [`未知 kind ${row.kind}`] }
}

async function main() {
  const doc = JSON.parse(readFileSync(mappingsPath, 'utf8'))
  if (!Array.isArray(doc.mappings)) throw new Error('mappings.json 缺少 mappings')
  const dir = mkdtempSync(join(tmpdir(), 'dsa-map-'))
  const dbPath = join(dir, 'warehouse.db')
  let ds
  let failed = 0
  try {
    const { truth } = generateWarehouse(dbPath, { city: CITY, period: PERIOD, stations: STATIONS, seed: SEED })
    ds = openDataSource({ id: 'ds-synthetic', driver: 'sqlite', path: dbPath, label: '合成数仓' })
    const range = periodRange(PERIOD)
    const current = { city: CITY, from: range.from, to: range.to, period: PERIOD }
    const previous = { city: CITY, from: range.prevFrom, to: range.prevTo, period: range.prevPeriod }
    for (const row of doc.mappings) {
      const checked = await verifyRow(ds, row, truth, current, previous)
      row.verification = checked.verification
      if (checked.verification.state !== 'verified') {
        failed += 1
        console.error(`${row.kind} ${row.target}: ${checked.reasons.slice(0, 5).join('; ')}`)
      }
    }
  } finally {
    if (ds) await ds.close()
    rmSync(dir, { recursive: true, force: true })
  }
  const text = `${JSON.stringify(doc, null, 2)}\n`
  if (readFileSync(mappingsPath, 'utf8') !== text) writeFileSync(mappingsPath, text)
  if (failed) {
    console.error(`verification failed: ${failed}`)
    process.exitCode = 1
    return
  }
  console.log(`verified ${doc.mappings.length} mappings seed=${SEED} period=${PERIOD}`)
}

function invokedDirectly() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href
  } catch {
    return false
  }
}

if (invokedDirectly()) {
  main().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
