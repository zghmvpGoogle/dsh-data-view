// Load the metric libraries next to the scheme trees they were extracted from, and
// evaluate the scoring templates that have an executable form.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { latestPeriod, loadTree, periods, ROOT, schemeFacts } from './scheme.mjs'

export function libraryIndex() {
  return JSON.parse(readFileSync(join(ROOT, 'data/library/index.json'), 'utf8'))
}

/**
 * Every library on disk for the period (data/library/<period>/<city>/library.json),
 * with its index entry when registered, its scheme tree, and the facts read from that tree.
 */
export function libraries(period = latestPeriod()) {
  const index = libraryIndex()
  const dir = join(ROOT, 'data/library', period)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(city => existsSync(join(dir, city, 'library.json'))).sort().map(city => {
    const library = JSON.parse(readFileSync(join(dir, city, 'library.json'), 'utf8'))
    const tree = loadTree(city, period)
    const entry = index.find(e => e.dir === `${period}/${city}`) ?? null
    return { city, period, entry, library, tree, facts: schemeFacts(tree) }
  })
}

/** The libraries of every period that has scheme trees; `label` tells the periods apart in test names. */
export function allLibraries() {
  return periods().flatMap(period => libraries(period).map(lib => ({ ...lib, label: `${lib.city} ${period}` })))
}

/** All objects that carry `meta` (source, confidence, status). */
export function metaObjects(library) {
  return ['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules']
    .flatMap(kind => library[kind].map(object => ({ kind, object })))
    .concat(library.aggregation ? [{ kind: 'aggregation', object: library.aggregation }] : [])
}

// The evaluator lives in the engine; re-exported here for the library tests and scripts.
export { astRefs, evalExpr, exprText } from '../../engine/src/expr.ts'
export { EVALUATED, sameScore, score } from '../../engine/src/templates.ts'
