// Shared fixtures for the guard tests: the real library store, library versions cloned and edited in memory
// (the real data/library is never written), and mapping rows.
import { LibraryStore } from '../../library-host/src/store.ts'

export const store = new LibraryStore()

/** The 广州 version with a deep copy of its document, for tests to edit. */
export function gz() {
  const entry = store.index().find(e => e.scope.values.includes('广州'))
  return { entry, doc: structuredClone(store.doc(entry.versionId)) }
}

/** Lock a scoring rule the way the extraction guide describes: an open error issue, suggestion “确认前不得使用”, rule in refs. */
export function lockRule(version, ruleId, { id = 99, status = 'open', severity = 'error', suggestion = '确认前不得使用本规则（score_delivery_on_time_rate）。其余规则不受影响。' } = {}) {
  version.doc.validationIssues.push({ id, kind: '规则冲突', severity, location: '3.1', problem: '两套计分方式', original: '…', draft: '…', suggestion, refs: [ruleId], source: [], status })
  return version
}

/** Mapping rows with the given measure ids verified / mapped-but-unverified. */
export const mappingRows = ({ verified = [], unverified = [] } = {}) => [
  ...verified.map(target => ({ kind: 'measure', target, state: 'confirmed', verification: { state: 'verified', at: '2026-10-17T00:00:00Z', sample: 20 } })),
  ...unverified.map(target => ({ kind: 'measure', target, state: 'confirmed' })),
]
