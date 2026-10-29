#!/usr/bin/env node
// Score each non-voided run against facts.json by reading the dsh session.
// A missing session is recorded and skipped; one bad file does not abort the batch.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DEFAULT_SESSIONS_DIR, asList, expandHome, factsFor, parseArgs, readJson, scoreRun,
} from './eval-lib.mjs'

const USAGE = '用法：node scripts/eval/score.mjs --runs <runs.json> --facts <facts.json> --questions <questions.json> [--sessions-dir <dir>] --out <scores.json>'

function fail(message) {
  console.error(message)
  process.exit(2)
}

export function scoreAll({ runs, facts, sessionsDir }) {
  const items = []
  for (const run of asList(runs)) {
    if (!run || run.voided === true) continue
    items.push(scoreRun(run, { facts: factsFor(facts, run.id), sessionsDir }))
  }
  return items
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.runs || !opts.facts || !opts.questions || !opts.out) fail(USAGE)
  const sessionsDir = expandHome(opts['sessions-dir'] || DEFAULT_SESSIONS_DIR)
  const questions = readJson(opts.questions)
  if (!Array.isArray(questions) && !(questions && typeof questions === 'object')) fail('questions.json 不是 JSON')
  const items = scoreAll({ runs: readJson(opts.runs), facts: readJson(opts.facts), sessionsDir })
  mkdirSync(dirname(opts.out), { recursive: true })
  writeFileSync(opts.out, `${JSON.stringify(items, null, 2)}\n`)
  const errors = items.filter(item => item.error).length
  console.log(`判分 ${items.length} 次，会话缺失或读失败 ${errors}`)
  for (const item of items) {
    const tools = item.stats?.toolCalls ?? 0
    const tokens = item.stats?.tokens?.total ?? 0
    const flag = item.error ? ` error=${item.error}` : ` facts=${item.factsPass}/${item.factsTotal}`
    console.log(`${item.name}#${item.rep} tools=${tools} rejects=${item.stats?.rejects ?? 0} numberRejects=${item.stats?.numberRejects ?? 0} tokens=${tokens}${flag}`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main()
