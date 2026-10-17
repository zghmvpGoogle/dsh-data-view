// Helpers for the scoring tests (B1-B5): library loader, local trace sink, station builder.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const ROOT = root
export const gz = JSON.parse(readFileSync(join(root, 'data/library/2026-10/广州/library.json'), 'utf8'))
export const sz = JSON.parse(readFileSync(join(root, 'data/library/2026-10/深圳/library.json'), 'utf8'))

/** Minimal TraceSink for tests. */
export function makeSink() {
  const map = {}
  return { add: t => (map[t.id] = t, t.id), get: id => map[id], all: () => map }
}

/** Clean measures for a station: every score near the middle, no bad days. Override with `over`. */
export const BASE_MEASURES = {
  pushed_delivery_orders: 10000, late_delivery_orders: 400, fake_orders_not_late: 0,
  severe_late_8_30_orders: 100, severe_late_30_60_orders: 0, severe_late_60_orders: 0,
  fake_supplement_orders: 0, fake_click_delivered_orders: 16, brush_orders: 0,
  duration_2_1km_minutes: 20, duration_all_minutes: 25, main_effort_complaint_tickets: 10,
  completed_delivery_orders: 10000, a_rider_completed_orders: 4000, station_completed_orders: 10000, a_rider_attendance_person_days: 100,
  red_light_passes: 20, signalized_intersection_passes: 100, wrong_way_distance: 300, travel_distance: 10000,
  speeding_intersection_passes: 3, intersection_passes: 100, helmet_qualified_riders: 80, helmet_sampled_riders: 100,
  delivery_reason_cancel_orders: 5, effective_scheduled_riders: 110, estimated_orders: 10000, station_safety_efficiency: 100,
  normal_attendance_riders: 95, scheduled_riders: 100, behavior_complaint_orders: 2, complaint_orders: 10,
  invalid_salary_closes: 0,
}

/** Station with issued params: X for duration/A-rider efficiency, Y/Z/X for main effort, A for A-rider share. */
export function station(id = 's1', over = {}) {
  const { measures, group, params, facts, days, previous, ...rest } = over
  return {
    id,
    group: { 站点难度: 'B', 新老城: '老城', 站点类型: 'A类站点', 排名区域: '广州-B', ...group },
    measures: { ...BASE_MEASURES, ...measures },
    params: params ?? {
      score_delivery_duration_2_1km: { X: 20 },
      score_a_rider_order_share: { A: 0.4 },
      score_a_rider_efficiency: { X: 40 },
      score_main_effort_complaint_rate: { Z: 0.0005, Y: 0.001, X: 0.002 },
      score_delivery_duration_all: { X: 25 },
    },
    ...(facts ? { facts } : {}), ...(days ? { days } : {}), ...(previous ? { previous } : {}), ...rest,
  }
}

/** A flat month of days: each day carries the per-day measures; `perDay(i)` builds day i's measures. */
export function monthDays(n, perDay, flags = () => undefined) {
  return Array.from({ length: n }, (_, i) => {
    const day = String(i + 1).padStart(2, '0')
    return { date: `2026-10-${day}`, measures: perDay(i), ...(flags(i) ? { flags: flags(i) } : {}) }
  })
}

export const approx = (a, b, eps = 1e-9) => Math.abs(a - b) < eps

/** Score a station and index the items by rule id. */
export function items(score) {
  return Object.fromEntries(score.items.map(i => [i.rule, i]))
}
