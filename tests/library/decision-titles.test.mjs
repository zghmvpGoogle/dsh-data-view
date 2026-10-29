// Every decision and engine interpretation has a Chinese title, stable across periods.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ROOT } from './scheme.mjs'

const dir = join(ROOT, 'data/library/decisions')
// <period>.json only: <period>.confirmations.json is what the page writes when someone confirms a decision
const files = readdirSync(dir).filter(name => /^\d{4}-\d{2}\.json$/.test(name)).sort()

/** Decisions and interpretations of one table, tagged so a failure says which list it came from. */
function entries(table) {
  return [
    ...(table.decisions ?? []).map(entry => ({ ...entry, kind: 'decision' })),
    ...(table.interpretations ?? []).map(entry => ({ ...entry, kind: 'interpretation' })),
  ]
}

const tables = files.map(name => ({
  name,
  period: name.replace(/\.json$/, ''),
  table: JSON.parse(readFileSync(join(dir, name), 'utf8')),
}))

test('每条决策和口径都有标题，长度 6–24，不含英文 key 原文', () => {
  assert.ok(files.length > 0, 'data/library/decisions 里没有决策表')
  const bad = []
  for (const { name, table } of tables) {
    assert.ok(Array.isArray(table.decisions) && table.decisions.length > 0, `${name} 没有 decisions`)
    assert.ok(Array.isArray(table.interpretations) && table.interpretations.length > 0, `${name} 没有 interpretations`)
    for (const entry of entries(table)) {
      const title = entry.title
      const len = typeof title === 'string' ? [...title].length : 0
      const rawKey = typeof entry.key === 'string' ? entry.key : ''
      if (typeof title !== 'string' || title !== title.trim() || len < 6 || len > 24 || title.toLowerCase().includes(rawKey.toLowerCase())) {
        bad.push(`${name} ${entry.kind} ${rawKey} title=${JSON.stringify(title)} len=${len}`)
      }
    }
  }
  assert.deepEqual(bad, [])
})

test('同一个 key 跨期间标题一致', () => {
  const byKey = new Map()
  for (const { period, table } of tables) {
    for (const entry of entries(table)) {
      const prev = byKey.get(entry.key)
      if (!prev) byKey.set(entry.key, { title: entry.title, period })
      else if (prev.title !== entry.title) byKey.set(entry.key, { title: prev.title, period: prev.period, conflict: `${prev.period}=${JSON.stringify(prev.title)} vs ${period}=${JSON.stringify(entry.title)}` })
    }
  }
  const conflicts = [...byKey.entries()].filter(([, value]) => value.conflict).map(([key, value]) => `${key}: ${value.conflict}`)
  assert.deepEqual(conflicts, [])
})
