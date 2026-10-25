#!/usr/bin/env node
// Summarise scored runs. Below 80% agreement with the human check, pi points are discarded.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildReport, parseArgs, readJson } from './eval-lib.mjs'

const USAGE = '用法：node scripts/eval/report.mjs --scores <scores.json> (--judge <judge.json> [--check <claude-check.json>] [--human <claude-judge.json>] | --human <claude-judge.json>) --questions <questions.json> --out <report.md>'

function fail(message) {
  console.error(message)
  process.exit(2)
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.scores || !(opts.judge || opts.human) || !opts.questions || !opts.out) fail(USAGE)
  const report = buildReport({
    scores: readJson(opts.scores),
    judge: opts.judge ? readJson(opts.judge) : null,
    check: opts.check ? readJson(opts.check) : null,
    human: opts.human ? readJson(opts.human) : null,
    questions: readJson(opts.questions),
  })
  mkdirSync(dirname(opts.out), { recursive: true })
  writeFileSync(opts.out, report)
  console.log(`报告已写入 ${opts.out}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main()
