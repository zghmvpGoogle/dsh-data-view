#!/usr/bin/env node
// Move the runtime state a host before docs/review-2026-10-29.md §6.6 left in the data repository into the state
// directory (DSA_STATE_DIR, else $DSH_HOME/dsa): decision confirmations, reviews, annotations, decision proposals,
// runs, reconciliations, settlements, exports, and mapping files of page connections. Every move is recorded in the
// audit log (<state>/dsa.db). Tracked files the host changed (a committed mapping file) are copied into the state
// overlay and listed; with --restore-tracked they are also put back to the committed version.
//
//   node scripts/dsa/migrate-state.mjs [--dry-run] [--state <dir>] [--repo <dir>] [--restore-tracked]
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AuditLog } from '../../library-host/src/audit.ts'
import { resolveStateDir } from '../../library-host/src/store.ts'

/** Library-relative runtime state and where it goes in the state directory (the same relative path). */
const LIBRARY_STATE = [
  { dir: 'decisions', match: name => /\.confirmations\.json$/.test(name) },
  { dir: 'reviews', match: () => true },
  { dir: 'annotations', match: () => true },
  { dir: 'proposals', match: name => /^dp-[\w-]+\.json$/.test(name) },
]
/** Repository directories of runtime records and their place in the state directory. */
const REPO_STATE = [
  { from: 'data/runs', to: 'runs' },
  { from: 'data/settlements', to: 'settlements' },
  { from: 'data/exports', to: 'exports' },
]

function files(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...files(full))
    else if (!/\.tmp$/.test(entry.name)) out.push(full)
  }
  return out
}

function git(repo, args) {
  try { return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null }
}

/** Two confirmation files of one period: every key, the earlier confirmation where both have one. */
function mergeConfirmations(a, b) {
  const confirmed = { ...b.confirmed }
  for (const [key, mark] of Object.entries(a.confirmed ?? {})) {
    if (!confirmed[key] || String(mark.at) < String(confirmed[key].at)) confirmed[key] = mark
  }
  return { ...b, confirmed }
}

/**
 * Plan and (unless dryRun) carry out the move.
 * @returns what moved, what was merged or copied, and what was left because the state already had a different file.
 */
export function migrateState({ repo, state, dryRun = false, restoreTracked = false, now = () => new Date() }) {
  const report = { moved: [], merged: [], copied: [], restored: [], conflicts: [] }
  const tracked = new Set((git(repo, ['ls-files', '-z']) ?? '').split('\0').filter(Boolean))
  const plan = []
  const library = join(repo, 'data/library')
  for (const { dir, match } of LIBRARY_STATE) {
    for (const file of files(join(library, dir))) {
      const rel = relative(library, file)
      if (!match(file.split(/[\\/]/).pop()) || tracked.has(relative(repo, file))) continue
      plan.push({ from: file, to: join(state, rel), kind: dir })
    }
  }
  for (const { from, to } of REPO_STATE) {
    for (const file of files(join(repo, from))) {
      if (tracked.has(relative(repo, file))) continue
      plan.push({ from: file, to: join(state, to, relative(join(repo, from), file)), kind: to })
    }
  }
  // mapping files: an untracked one (a page connection's own file) moves; a tracked one the host changed is copied
  const changed = new Set((git(repo, ['diff', '--name-only', '-z', 'HEAD']) ?? '').split('\0').filter(Boolean))
  for (const dir of ['data/library/mappings', 'data/library', 'fixtures/synthetic']) {
    const abs = join(repo, dir)
    if (!existsSync(abs)) continue
    for (const name of readdirSync(abs)) {
      if (!(dir === 'data/library/mappings' ? /\.json$/ : /mappings.*\.json$/).test(name) || !statSync(join(abs, name)).isFile()) continue
      const rel = `${dir}/${name}`
      const to = join(state, 'repo', rel)
      if (!tracked.has(rel)) plan.push({ from: join(repo, rel), to, kind: 'mappings' })
      else if (changed.has(rel)) plan.push({ from: join(repo, rel), to, kind: 'mappings', copy: true, rel })
    }
  }

  const audit = dryRun ? null : new AuditLog(join(state, 'dsa.db'), now)
  for (const step of plan) {
    const label = { from: relative(repo, step.from), to: relative(state, step.to) }
    const same = existsSync(step.to) && readFileSync(step.to).equals(readFileSync(step.from))
    if (existsSync(step.to) && !same) {
      if (step.kind === 'decisions') {
        report.merged.push(label)
        if (!dryRun) {
          const merged = mergeConfirmations(JSON.parse(readFileSync(step.from, 'utf8')), JSON.parse(readFileSync(step.to, 'utf8')))
          writeFileSync(step.to, `${JSON.stringify(merged, null, 2)}\n`)
          rmSync(step.from)
          audit.record('migrate', 'state.merge', `file:${label.to}`, label)
        }
      } else {
        report.conflicts.push(label)
      }
      continue
    }
    if (step.copy) {
      report.copied.push(label)
      if (!dryRun) {
        mkdirSync(dirname(step.to), { recursive: true })
        copyFileSync(step.from, step.to)
        audit.record('migrate', 'state.copy', `file:${label.to}`, label)
        if (restoreTracked && git(repo, ['checkout', 'HEAD', '--', step.rel]) !== null) report.restored.push(step.rel)
      }
      continue
    }
    report.moved.push(label)
    if (dryRun) continue
    mkdirSync(dirname(step.to), { recursive: true })
    if (same) rmSync(step.from)
    else {
      try { renameSync(step.from, step.to) } catch { copyFileSync(step.from, step.to); rmSync(step.from) }
    }
    audit.record('migrate', 'state.move', `file:${label.to}`, label)
  }
  audit?.close()
  return report
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2)
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const repo = value('--repo') ?? join(dirname(fileURLToPath(import.meta.url)), '../..')
  const state = resolveStateDir(value('--state'))
  const dryRun = args.includes('--dry-run')
  const report = migrateState({ repo, state, dryRun, restoreTracked: args.includes('--restore-tracked') })
  const lines = [
    `${dryRun ? '将要' : '已'}迁移到 ${state}：`,
    ...report.moved.map(m => `  移动 ${m.from} → ${m.to}`),
    ...report.merged.map(m => `  合并 ${m.from} → ${m.to}`),
    ...report.copied.map(m => `  复制（仓库里的已提交文件被改过）${m.from} → ${m.to}`),
    ...report.restored.map(r => `  已恢复为提交版本 ${r}`),
    ...report.conflicts.map(m => `  冲突，未处理（状态目录里已有不同的文件）${m.from} ↔ ${m.to}`),
  ]
  if (lines.length === 1) lines.push('  仓库里没有运行时状态')
  console.log(lines.join('\n'))
}
