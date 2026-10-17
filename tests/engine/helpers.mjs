// Shared fixtures for engine tests.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const lib = JSON.parse(readFileSync(join(root, 'data/library/2026-10/广州/library.json'), 'utf8'))
export const libSz = JSON.parse(readFileSync(join(root, 'data/library/2026-10/深圳/library.json'), 'utf8'))

/** Station input: difficulty and ranking region in group, completed orders as measure. */
export function st(id, difficulty, region, orders, facts) {
  return { id, group: { 站点难度: difficulty, 排名区域: region }, measures: { completed_delivery_orders: orders }, ...(facts ? { facts } : {}) }
}

/** Hand-built StationScore with only the fields grading and payout read. */
export function sc(station, total, gradeSteps = 0, items = []) {
  return {
    station, items,
    weighted: { value: total, trace: `${station}/total/w` }, adjust: { value: 0, trace: `${station}/total/a` },
    total: { value: total, trace: `${station}/total/aggregation_total` }, gradeSteps, appliedOverrides: [],
  }
}

export const byId = grades => Object.fromEntries(grades.map(g => [g.station, g]))
