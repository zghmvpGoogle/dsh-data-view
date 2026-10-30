// Payout: bonus pool, 3/2/1 allocation, 极差 rank penalty with boundary rule, overrides, accident waiver.
// Money is kept as exact floats while computing and converted to integer cents only at output (see apportion).

import type { Computed, LibraryDoc, PayoutResult, StationGrade, StationInput, StationPayout, StationScore, TraceSink } from './types.ts'
import { decisionKeysFor, traceId } from './trace.ts'
import { isViolator } from './grade.ts'
import { markedRules, overrideOf } from './executors.ts'
import { MissingParamError, param } from './params.ts'

const EPS = 1e-9

export interface AccidentDeduction {
  station: string
  amount: number
  /** Special-day grade of the day the accident happened. */
  specialDayGrade: string
  /** Effective capacity rate of that day (1 = 100%). */
  capacityRate: number
}

export interface PayoutFacts {
  /** Accident deductions to be waived by payout_accident_waiver; without them the waiver is skipped. */
  accidentDeductions?: AccidentDeduction[]
  /** Measure ids subtracted from completed orders when the data carries them (library folds them into completed_delivery_orders). */
  excludeMeasures?: string[]
}

const DEFAULT_EXCLUDE = ['abnormal_delivery_orders', 'big_net_orders']

/** Round to cents, half away from zero, tolerant of float noise. */
export function toCents(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x) * 100 + 1e-7)
}

/**
 * Largest-remainder apportionment to cents: returns integer cents per value whose sum is exactly
 * toCents(sum of values). Leftover cents go to the largest fractional parts, ties to the earlier index.
 */
export function apportionCents(values: number[]): number[] {
  const total = toCents(values.reduce((a, b) => a + b, 0))
  const floors = values.map(v => Math.floor(v * 100 + 1e-7))
  let rest = total - floors.reduce((a, b) => a + b, 0)
  const order = values.map((v, i) => ({ i, frac: v * 100 - floors[i] })).sort((a, b) => b.frac - a.frac || a.i - b.i)
  for (let k = 0; rest > 0 && order.length; k++, rest--) floors[order[k % order.length].i]++
  for (let k = order.length - 1; rest < 0 && order.length; k--, rest++) floors[order[(k + order.length) % order.length].i]--
  return floors
}

/** Accident waiver ratio by special-day grade and capacity rate (payout_accident_waiver rows; lines 85%/100% by decision accident-waiver-lines). */
export function accidentWaiverRatio(rule: any, grade: string, rate: number): number {
  const zero = param(rule, 'payout_accident_waiver', 'params.zeroLine', 'number')
  const full = param(rule, 'payout_accident_waiver', 'params.fullLine', 'number')
  const partial = param(rule, 'payout_accident_waiver', 'params.partialWaiver', 'number')
  if (grade === '优秀') return rate >= zero ? 1 : partial * (rate / zero)
  if (grade === '极差') return rate >= full ? partial * (rate / full) : 0
  if (rate >= full) return 1
  if (rate >= zero) return partial * ((rate - zero) / (full - zero))
  return 0
}

/** Penalty rate per station from the front/back split of 极差 stations ranked by total (best first). */
export function rankPenaltyRates(
  ranked: Array<{ id: string; total: number; orders: number }>,
  p: { frontShare: number; frontRate: number; backRate: number; frontIfAtLeast: number },
): Record<string, { rate: number; frontPortion: number; boundary: boolean }> {
  const out: Record<string, { rate: number; frontPortion: number; boundary: boolean }> = {}
  const sumOrders = ranked.reduce((a, s) => a + s.orders, 0)
  const cut = p.frontShare * sumOrders
  // Tied totals form a block that is decided as one unit so equal scores pay equal rates.
  let i = 0
  let before = 0
  while (i < ranked.length) {
    let j = i
    while (j + 1 < ranked.length && Math.abs(ranked[j + 1].total - ranked[i].total) < EPS) j++
    const orders = ranked.slice(i, j + 1).reduce((a, s) => a + s.orders, 0)
    const inFront = orders > 0 ? Math.min(Math.max(cut - before, 0), orders) / orders : (before < cut - EPS ? 1 : 0)
    const front = inFront >= p.frontIfAtLeast - EPS
    for (let k = i; k <= j; k++) {
      out[ranked[k].id] = { rate: front ? p.frontRate : p.backRate, frontPortion: inFront, boundary: inFront > EPS && inFront < 1 - EPS }
    }
    before += orders
    i = j + 1
  }
  return out
}

export function computePayout(
  lib: LibraryDoc,
  grades: StationGrade[],
  scores: StationScore[],
  stations: StationInput[],
  sink: TraceSink,
  facts: PayoutFacts = {},
): PayoutResult {
  const skipped: Array<{ object: string; reason: string }> = []
  const poolRule = lib.payoutRules.find(r => r.id === 'payout_bonus_pool')
  const allocRule = lib.payoutRules.find(r => r.id === 'payout_allocation')
  const penRule = lib.payoutRules.find(r => r.id === 'payout_penalty')
  const waiverRule = lib.payoutRules.find(r => r.id === 'payout_accident_waiver')
  const noPenaltyOverride = overrideOf(lib, 'new_station_no_penalty')
  const orderMeasure = param(poolRule, 'payout_bonus_pool', 'machine.weight', 'string')
  const perUnit = param(poolRule, 'payout_bonus_pool', 'machine.params.perUnit', 'number')
  const multiples = param<Record<string, number>>(allocRule, 'payout_allocation', 'machine.params.multiples', 'object')
  const pen = {
    frontShare: param(penRule, 'payout_penalty', 'machine.params.frontShare', 'number'),
    frontRate: param(penRule, 'payout_penalty', 'machine.params.frontRate', 'number'),
    backRate: param(penRule, 'payout_penalty', 'machine.params.backRate', 'number'),
    frontIfAtLeast: param(penRule, 'payout_penalty', 'machine.params.frontIfAtLeast', 'number'),
  }
  const penaltyGrade = param(penRule, 'payout_penalty', 'machine.params.grade', 'string')
  // the new-station no-penalty window (decision-table parameter new-station-no-penalty-days) exists only with its override
  const noPenaltyDays = noPenaltyOverride ? param(noPenaltyOverride, noPenaltyOverride.id, 'change.withinDays', 'number') : null
  let violationRate: number | undefined
  const violationRateOf = (): number => (violationRate ??= surchargePerOrder(lib))
  const exclude = facts.excludeMeasures ?? DEFAULT_EXCLUDE

  const byId = new Map(stations.map(s => [s.id, s]))
  const scoreOf = new Map(scores.map(s => [s.station, s]))

  // Orders per station: completed orders minus optional abnormal / 大网 measures when present.
  const orders = new Map<string, number>()
  for (const g of grades) {
    const st = byId.get(g.station)
    const raw = st?.measures?.[orderMeasure]
    if (raw === null || raw === undefined) {
      orders.set(g.station, 0)
      skipped.push({ object: `${g.station}/${orderMeasure}`, reason: '缺少配送完成单量，按 0 单计入奖金包与分配' })
      continue
    }
    let n = raw
    for (const m of exclude) n -= st?.measures?.[m] ?? 0
    orders.set(g.station, Math.max(0, n))
  }

  const totalOrders = [...orders.values()].reduce((a, b) => a + b, 0)
  const basePool = perUnit * totalOrders

  // --- penalties on 极差 stations ---
  const worst = grades.filter(g => g.grade === penaltyGrade)
  const ranked = worst
    .map(g => ({ id: g.station, total: scoreOf.get(g.station)?.total.value ?? -Infinity, orders: orders.get(g.station) ?? 0 }))
    .sort((a, b) => b.total - a.total || (a.id < b.id ? -1 : 1))
  const rates = rankPenaltyRates(ranked, pen)
  const penaltyExact = new Map<string, number>()
  const penaltyInfo = new Map<string, { rate: number; extra: number; exempt: boolean; boundary: boolean; frontPortion: number; violator: boolean }>()
  for (const g of worst) {
    const st = byId.get(g.station)
    const sc = scoreOf.get(g.station)
    const r = rates[g.station]
    const n = orders.get(g.station) ?? 0
    const days = st?.facts?.newStationDays
    const exempt = noPenaltyDays !== null && typeof days === 'number' && days <= noPenaltyDays
    // 4.15 / 4.16 (decision worst-violation-penalty): the surcharge is for a violator that was worst by its score already
    // ("如站点已为极差站点"); one that fell to worst through the downgrade pays the rank penalty only
    const violator = sc ? isViolator(lib, sc, st) && g.baseGrade === penaltyGrade : false
    // New-station exemption waives the rank penalty only; the violation surcharge is a separate liability.
    const rank = exempt ? 0 : r.rate * n
    const extra = violator ? violationRateOf() * n : 0
    penaltyExact.set(g.station, rank + extra)
    penaltyInfo.set(g.station, { rate: r.rate, extra, exempt, boundary: r.boundary, frontPortion: r.frontPortion, violator })
  }
  const penaltyIds = worst.map(g => g.station)
  const penaltyCents = apportionCents(penaltyIds.map(id => penaltyExact.get(id) as number))
  const penaltyCentsOf = new Map(penaltyIds.map((id, i) => [id, penaltyCents[i]]))
  const penaltyTotalCents = penaltyCents.reduce((a, b) => a + b, 0)

  // --- pool ---
  const poolCents = toCents(basePool) + penaltyTotalCents
  const poolId = traceId(null, 'payout', 'payout_bonus_pool')
  const poolKeys = decisionKeysFor(lib, ['payout_bonus_pool', 'payout_station_total', 'completed_delivery_orders'])
  sink.add({
    id: poolId, kind: 'payout', object: 'payout_bonus_pool',
    inputs: [
      { name: '配送完成单量合计', value: totalOrders },
      { name: '基础奖励标准(元/单)', value: perUnit },
      { name: '极差扣罚流入', value: penaltyTotalCents / 100 },
    ],
    rule: `奖金包 = ${perUnit} 元 × 配送完成单量(剔除异常、大网订单) + 极差站点扣罚`,
    overrides: [], decisionKeys: poolKeys, value: poolCents / 100,
  })
  const pool: Computed = { value: poolCents / 100, trace: poolId }

  // --- allocation by multiples ---
  const eligible = grades.filter(g => g.grade !== null && multiples[g.grade] !== undefined)
  const weightedDenominator = eligible.reduce((a, g) => a + multiples[g.grade as string] * (orders.get(g.station) ?? 0), 0)
  let undistributed = 0
  const bonusExactOf = new Map<string, number>()
  if (eligible.length === 0 || weightedDenominator <= 0) {
    undistributed = poolCents / 100
    skipped.push({ object: 'payout_allocation', reason: '没有可分配的优秀/良好/合格站点（或其单量为 0），奖金包未分配' })
  } else {
    for (const g of eligible) {
      const n = orders.get(g.station) ?? 0
      bonusExactOf.set(g.station, (poolCents / 100) * multiples[g.grade as string] * n / weightedDenominator)
    }
  }
  const eligibleIds = [...bonusExactOf.keys()]
  const bonusCents = eligibleIds.length ? apportionCents(eligibleIds.map(id => bonusExactOf.get(id) as number)) : []
  const bonusCentsOf = new Map(eligibleIds.map((id, i) => [id, bonusCents[i]]))

  // --- accident waiver ---
  const accidentOf = new Map<string, number>()
  let accidentDeducted = 0
  const accidents = facts.accidentDeductions
  if (!accidents || accidents.length === 0) {
    skipped.push({ object: 'payout_accident_waiver', reason: '未提供当日运营事故扣罚与有效运力达成率，事故豁免未执行' })
  } else if (!waiverRule) {
    skipped.push({ object: 'payout_accident_waiver', reason: '指标库没有 payout_accident_waiver 规则' })
  } else {
    for (const a of accidents) {
      const st = byId.get(a.station)
      const isNew = typeof st?.facts?.newStationDays === 'number' || st?.facts?.firstMonth === true
      const ratio = isNew ? 0 : accidentWaiverRatio(waiverRule, a.specialDayGrade, a.capacityRate)
      const net = a.amount * (1 - ratio)
      accidentOf.set(a.station, (accidentOf.get(a.station) ?? 0) + net)
      accidentDeducted += net
    }
  }

  // --- station results and traces ---
  const results: StationPayout[] = grades.map(g => {
    const multiple = g.grade !== null && multiples[g.grade] !== undefined ? multiples[g.grade] : null
    const bonus = (bonusCentsOf.get(g.station) ?? 0) / 100
    const accident = toCents(accidentOf.get(g.station) ?? 0) / 100
    const penalty = (penaltyCentsOf.get(g.station) ?? 0) / 100 + accident
    const n = orders.get(g.station) ?? 0
    const info = penaltyInfo.get(g.station)
    const overrides: string[] = []
    let rule: string
    let object: string
    let keys: string[]
    if (info) {
      object = 'payout_penalty'
      keys = decisionKeysFor(lib, ['payout_penalty', 'payout_penalty_boundary', ...(noPenaltyOverride ? [noPenaltyOverride.id] : []), 'qualified-line', ...markedRules(lib, 'violation')])
      if (info.exempt && noPenaltyOverride) overrides.push(noPenaltyOverride.id)
      if (info.boundary) overrides.push('payout_penalty_boundary')
      rule = info.exempt
        ? `极差站点，新开业 ${noPenaltyDays} 天内免于强排扣罚`
        : `极差强排扣罚：前 ${pen.frontShare * 100}% 单量 ${pen.frontRate} 元/单，其余 ${pen.backRate} 元/单；分界站点前段占比 ${(info.frontPortion * 100).toFixed(1)}%，适用 ${info.rate} 元/单`
      if (info.violator) rule += `；刷单/虚假补时叠加 ${violationRateOf()} 元/单`
    } else {
      object = 'payout_allocation'
      keys = decisionKeysFor(lib, ['payout_allocation', 'payout_bonus_pool', 'completed_delivery_orders'])
      rule = multiple === null ? '无分配资格' : `按倍数 ${multiple} 分配：奖金包 × ${multiple}×单量 ÷ Σ(倍数×单量)`
    }
    const id = traceId(g.station, 'payout', object)
    sink.add({
      id, kind: 'payout', object,
      inputs: [
        { name: '评级', value: g.grade, from: g.trace },
        { name: '配送完成单量', value: n },
        { name: '奖金包', value: pool.value, from: poolId },
        ...(info ? [{ name: '扣罚单价(元/单)', value: info.exempt ? 0 : info.rate }] : [{ name: '倍数', value: multiple }]),
      ],
      rule, overrides, decisionKeys: keys, value: bonus - penalty,
    })
    return { station: g.station, multiple, bonus, penalty, net: Math.round((bonus - penalty) * 100) / 100, trace: id }
  })

  return {
    pool,
    stations: results,
    penaltyIntoPool: penaltyTotalCents / 100,
    undistributed,
    accidentDeducted: accidents ? Math.round(accidentDeducted * 100) / 100 : undefined,
    skipped,
  }
}

/**
 * Surcharge per order on a worst station that violated (decision worst-violation-penalty): params.atWorstPerOrder of
 * the violation rules (decision-table parameter violation-surcharge-*). Every violation rule of the library must
 * carry it, and with the same value, since a declared violation does not say which rule it broke.
 * @throws MissingParamError when the library has no violation rule, a rule lacks the value, or the rules disagree.
 */
function surchargePerOrder(lib: LibraryDoc): number {
  const violation = markedRules(lib, 'violation')
  const rules = lib.scoringRules.filter(r => violation.includes(r.id))
  if (!rules.length) throw new MissingParamError('violation 标记的计分规则', 'params.atWorstPerOrder', '库里没有违规规则，算不出违规加扣')
  const values = rules.map(r => param(r, r.id, 'params.atWorstPerOrder', 'number'))
  if (new Set(values).size > 1) throw new MissingParamError(rules.map(r => r.id).join(' / '), 'params.atWorstPerOrder', `各条违规规则的加扣单价不一致：${values.join('、')}`)
  return values[0]
}
