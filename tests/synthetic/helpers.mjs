// Shared checks for synthetic multi-city and fuzz runs. Not a test file.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const PERIOD = '2026-10'
export const SEED = 20261018
export const TOL = 1e-9

export const readJson = (root, path) => JSON.parse(readFileSync(join(root, path), 'utf8'))

export function assertClose(actual, expected, label) {
  if (typeof expected === 'number') {
    assert.equal(typeof actual, 'number', label)
    if (Number.isInteger(expected)) assert.equal(actual, expected, label)
    else assert.ok(Math.abs(actual - expected) <= TOL, `${label}: ${actual} vs ${expected}`)
    return
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), label)
    assert.equal(actual.length, expected.length, label)
    expected.forEach((item, index) => assertClose(actual[index], item, `${label}[${index}]`))
    return
  }
  if (expected && typeof expected === 'object') {
    assert.equal(typeof actual, 'object', label)
    assert.ok(actual, label)
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `${label} keys`)
    for (const key of Object.keys(expected)) assertClose(actual[key], expected[key], `${label}.${key}`)
    return
  }
  assert.equal(actual, expected, label)
}

export function assertStationMatches(got, want, label) {
  assert.equal(got.name, want.name, label)
  assert.deepEqual(got.group, want.group, `${label} group`)
  assertClose(got.measures, want.measures, `${label} measures`)
  assertClose(got.params, want.params, `${label} params`)
  assertClose(got.facts, want.facts, `${label} facts`)
  if (want.previous == null) assert.equal(got.previous, undefined, `${label} previous`)
  else assertClose(got.previous, want.previous, `${label} previous`)
  assertClose(daysWithout(got, want, label), want.days, `${label} days`)
}

/**
 * The loader also reads per day what the library's daily overrides need (next-optimization-plan 26.4, e.g. 预估单量
 * for 低达成按达标); the truth's days hold only the default set because the warehouse splits those measures over the
 * days itself. Such an extra measure must add up to the monthly value; it is then left out of the comparison.
 */
export function daysWithout(got, want, label) {
  const truthIds = new Set(want.days.flatMap(day => Object.keys(day.measures)))
  const extra = new Set(got.days.flatMap(day => Object.keys(day.measures)).filter(id => !truthIds.has(id)))
  for (const id of extra) {
    const sum = got.days.reduce((n, day) => n + (day.measures[id] ?? 0), 0)
    assertClose(sum, got.measures[id], `${label} 逐日 ${id} 之和`)
  }
  return got.days.map(day => ({ ...day, measures: Object.fromEntries(Object.entries(day.measures).filter(([id]) => !extra.has(id))) }))
}

export function hasBadNumber(value) {
  if (typeof value === 'number') return !Number.isFinite(value)
  if (Array.isArray(value)) return value.some(hasBadNumber)
  if (value && typeof value === 'object') return Object.values(value).some(hasBadNumber)
  return false
}

export const cents = n => Math.round(n * 100)

/** City of a synthetic station: group.城市, else the prefix of 排名区域 (`城市-难度`). */
export function ownCity(station) {
  const named = station.group?.['城市']
  if (named) return named
  const region = station.group?.['排名区域'] || ''
  const dash = region.indexOf('-')
  return dash > 0 ? region.slice(0, dash) : ''
}

/**
 * Null grade is allowed only for an explicit non-participation reason (test site, new-city clause, exemption).
 * Missing last month or a missing measure is a data gap.
 */
export function participationProblem(station, result) {
  const excluded = (result.excluded ?? []).find(entry => entry.station === station.id)
  if (excluded) {
    const reason = excluded.reason ?? ''
    if (/缺少上月|缺度量/.test(reason)) return `排除原因像数据缺口：${reason}`
    if (!/不参加|不参评|测试站点|免考|不考核/.test(reason)) return `排除原因不明确：${reason}`
    return null
  }
  const grade = result.grades.find(entry => entry.station === station.id)
  if (!grade) return '没有评级也没有排除'
  if (grade.grade) return null
  const missing = result.scores.find(entry => entry.station === station.id)?.total?.missing
  const detail = missing?.detail ?? ''
  const kind = missing?.kind ?? ''
  if (!kind) return '评级为 null 但没有缺值原因'
  if (kind === 'missing-measure' || kind === 'missing-param' || /缺少上月|缺度量/.test(detail)) return `数据缺口 ${kind} ${detail}`
  if (kind === 'no-evaluator' || kind === 'not-assessed' || /不参加|免考|不考核|测试站点|新城/.test(detail)) return null
  return `评级为 null 但不是明确的不参评：${kind} ${detail}`
}

export function assertEngineInvariants(lib, input, result, label = '') {
  const prefix = label ? `${label} ` : ''
  for (const trace of Object.values(result.traces)) {
    assert.equal(hasBadNumber(trace), false, `${prefix}${trace.id} has NaN or Infinity`)
  }
  for (const station of input.stations) {
    const problem = participationProblem(station, result)
    assert.equal(problem, null, `${prefix}${station.id} ${problem}`)
  }
  const penRule = lib.payoutRules.find(rule => rule.id === 'payout_penalty')
  const penaltyGrade = penRule?.machine?.params?.grade ?? penRule?.params?.grade ?? '极差'
  const alloc = lib.payoutRules.find(rule => rule.id === 'payout_allocation')
  const multiples = alloc?.machine?.params?.multiples ?? alloc?.params?.multiples ?? { 优秀: 3, 良好: 2, 合格: 1 }
  for (const payout of result.payout.stations) {
    const grade = result.grades.find(entry => entry.station === payout.station)?.grade
    if (payout.bonus > 0) {
      assert.ok(grade != null && Object.prototype.hasOwnProperty.call(multiples, grade), `${prefix}${payout.station} ${grade} bonus`)
    }
    if (payout.penalty > 0) assert.equal(grade, penaltyGrade, `${prefix}${payout.station} penalty`)
  }
  const sum = result.payout.stations.reduce((acc, payout) => acc + cents(payout.bonus), 0)
  const eligible = result.grades.some(entry => entry.grade != null && Object.prototype.hasOwnProperty.call(multiples, entry.grade))
  if (eligible) {
    assert.equal(sum, cents(result.payout.pool.value), `${prefix}bonus sum`)
  } else {
    // nobody can take a share (e.g. every station worst): the pool stays undistributed and the reason is recorded
    assert.equal(sum, 0, `${prefix}bonus without eligible station`)
    assert.ok((result.payout.skipped ?? []).some(item => item.object === 'payout_allocation'), `${prefix}undistributed pool not explained`)
  }
}

export function stationSignature(station) {
  const { id, name, ...rest } = station
  return JSON.stringify(rest)
}

function twinGroups(input) {
  const groups = new Map()
  for (const station of input.stations) {
    const key = stationSignature(station)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(station.id)
  }
  return [...groups.values()].filter(ids => ids.length >= 2)
}

/** Stations that differ only by id/name must share the total. */
export function assertSameTotals(input, result, label = '') {
  for (const ids of twinGroups(input)) {
    const totals = ids.map(id => result.scores.find(score => score.station === id)?.total?.value ?? null)
    assert.equal(new Set(totals.map(value => (value == null ? 'null' : String(value)))).size, 1, `${label} ${ids.join(',')} totals ${totals}`)
  }
}

/** Stations that differ only by id/name must share the total and the grade. */
export function assertSameStations(input, result, label = '') {
  assertSameTotals(input, result, label)
  for (const ids of twinGroups(input)) {
    const grades = ids.map(id => result.grades.find(grade => grade.station === id)?.grade ?? null)
    assert.equal(new Set(grades).size, 1, `${label} ${ids.join(',')} grades ${grades}`)
  }
}
