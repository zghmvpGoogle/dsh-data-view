#!/usr/bin/env node
// Ask pi to judge non-numeric expected points. Parsing and the prompt live in eval-lib;
// this file only batches calls, retries capacity, and writes the files.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DEFAULT_SESSIONS_DIR, asList, buildJudgePrompt, capacityError, expandHome, extractSession,
  judgeNameOf, lastAssistantTextFromJsonl, loadSession, parseArgs, parseJudgeOutput,
  questionsById, readJson, replyDocument, sampleByQuestion,
} from './eval-lib.mjs'
import { buildInvocation, loadConfig, prepareRunDir, relayKey } from '../pi/run.mjs'

const USAGE = '用法：node scripts/eval/judge.mjs --scores <scores.json> --questions <questions.json> [--facts <facts.json>] [--sessions-dir <dir>] --out <judge.json> [--batch 4] [--sample 0.2] [--model grok|deepseek] [--dry-run]'
const CAPACITY_ATTEMPTS = 3
const CAPACITY_WAIT_MS = 30_000

function fail(message) {
  console.error(message)
  process.exit(2)
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let judgeAgent
/** --model: the role's alternate (scripts/pi/roles.json) when the primary is unavailable; omitted = the primary. */
let judgeModel
function spawnPi(prompt) {
  // The 评测员 role through the dsh relay (scripts/pi/roles.json); one agent dir for the whole batch.
  const inv = buildInvocation(loadConfig(), { role: 'judge', ...(judgeModel ? { model: judgeModel } : {}) })
  judgeAgent ??= prepareRunDir(inv, mkdtempSync(join(tmpdir(), 'eval-judge-pi-')))
  // stdin ignored: pi -p waits on a non-tty stdin and would hang. Same as `< /dev/null`.
  return spawnSync('pi', [...inv.args, '--no-session', prompt], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15 * 60 * 1000,
    env: { ...process.env, PI_CODING_AGENT_DIR: judgeAgent, DEEPSEEK_API_KEY: relayKey() ?? '' },
  })
}

function blob(result) {
  return `${result?.stderr || ''}\n${result?.stdout || ''}\n${result?.error?.message || ''}`
}

async function callPi(prompt, deps = {}) {
  const run = deps.spawnPi || spawnPi
  const wait = deps.sleep || sleep
  const attempts = deps.attempts || CAPACITY_ATTEMPTS
  const waitMs = deps.waitMs ?? CAPACITY_WAIT_MS
  let last = null
  for (let i = 1; i <= attempts; i++) {
    last = run(prompt)
    if (!capacityError(blob(last))) return last
    if (i < attempts) await wait(waitMs)
  }
  return last
}

function alignItems(parsed, expected) {
  const byPoint = new Map((parsed || []).map(item => [item.point, item]))
  return expected.map(point => byPoint.get(point) || { point, pass: false, reason: 'judge did not return this point' })
}

export async function judgeBatch(answers, deps = {}) {
  if (!answers.length) return []
  const prompt = buildJudgePrompt(answers)
  const names = new Set(answers.map(a => a.judgeName))
  const once = async () => {
    const result = await callPi(prompt, deps)
    if (capacityError(blob(result))) return { error: 'at capacity', parsed: null, raw: blob(result).slice(0, 300) }
    if (result?.error && !result.stdout) return { error: result.error.message, parsed: null, raw: '' }
    const text = lastAssistantTextFromJsonl(result.stdout)
    const parsed = parseJudgeOutput(text)
    return { error: parsed ? null : 'parse failed', parsed, raw: (text || result.stderr || '').slice(0, 300) }
  }
  let got = await once()
  const covered = got.parsed && [...names].every(name => got.parsed.some(item => item.name === name))
  // A bad JSON, or a batch that dropped an answer, gets one more call. Capacity retries sit inside callPi.
  if (!covered) {
    const again = await once()
    const againCovers = again.parsed && [...names].every(name => again.parsed.some(item => item.name === name))
    if (again.parsed && (againCovers || !got.parsed)) got = again
  }
  return answers.map(answer => {
    const hit = got.parsed?.find(item => item.name === answer.judgeName)
    if (!hit) return { ...answer.out, error: got.error || 'judge output missing this answer', raw: got.raw, items: alignItems([], answer.expected) }
    return { ...answer.out, items: alignItems(hit.items, answer.expected) }
  })
}

export function answersFromScores({ scores, questions, sessionsDir, facts = null }) {
  const qMap = questionsById(questions)
  const answers = []
  const skipped = []
  for (const score of asList(scores)) {
    if (!score || score.voided === true) continue
    const q = qMap.get(String(score.id))
    const expected = q?.expected || []
    const out = { name: score.name, id: score.id, rep: score.rep, sessionId: score.sessionId }
    if (score.error) {
      skipped.push({ ...out, error: score.error, items: alignItems([], expected) })
      continue
    }
    if (!q) {
      skipped.push({ ...out, error: `question not found: ${score.id}`, items: [] })
      continue
    }
    if (!expected.length) {
      skipped.push({ ...out, items: [] })
      continue
    }
    let events
    try { events = loadSession(sessionsDir, score.sessionId) } catch (err) {
      skipped.push({ ...out, error: err.message, items: alignItems([], expected) })
      continue
    }
    if (!events) {
      skipped.push({ ...out, error: `session not found: ${score.sessionId}`, items: alignItems([], expected) })
      continue
    }
    answers.push({
      judgeName: judgeNameOf(score),
      question: q.question || '',
      expected,
      reply: replyDocument(extractSession(events)),
      ...(facts?.[score.id]?.facts?.length ? { reference: facts[score.id].facts } : {}),
      out,
    })
  }
  return { answers, skipped }
}

function checkTemplate(picked, qMap) {
  return picked.map(item => {
    const expected = qMap.get(String(item.id))?.expected || []
    return {
      name: item.name,
      id: item.id,
      rep: item.rep,
      sessionId: item.sessionId,
      items: expected.map(point => ({ point, pass: null, reason: '' })),
    }
  })
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.scores || !opts.questions || !opts.out) fail(USAGE)
  if (typeof opts.model === 'string') judgeModel = opts.model
  const sessionsDir = expandHome(opts['sessions-dir'] || DEFAULT_SESSIONS_DIR)
  const questions = readJson(opts.questions)
  const scores = readJson(opts.scores)
  const batchSize = Math.max(1, Number(opts.batch || 4))
  const facts = opts.facts ? readJson(opts.facts) : null
  const { answers, skipped } = answersFromScores({ scores, questions, sessionsDir, facts })
  mkdirSync(dirname(opts.out), { recursive: true })

  if (opts.sample !== undefined) {
    const rate = opts.sample === true ? 0.2 : Number(opts.sample)
    const picked = sampleByQuestion(asList(scores).filter(item => item && item.voided !== true), Number.isFinite(rate) ? rate : 0.2)
    const template = checkTemplate(picked, questionsById(questions))
    writeFileSync(join(dirname(opts.out), 'claude-check.json'), `${JSON.stringify(template, null, 2)}\n`)
  }

  if (opts['dry-run']) {
    const batches = []
    for (let i = 0; i < answers.length; i += batchSize) {
      const slice = answers.slice(i, i + batchSize)
      batches.push({ names: slice.map(a => a.judgeName), prompt: buildJudgePrompt(slice) })
    }
    writeFileSync(opts.out, `${JSON.stringify({ dryRun: true, batches }, null, 2)}\n`)
    console.log(`dry-run ${batches.length} 批，未调用 pi`)
    return
  }

  const judged = [...skipped]
  for (let i = 0; i < answers.length; i += batchSize) {
    const slice = answers.slice(i, i + batchSize)
    const results = await judgeBatch(slice)
    judged.push(...results)
    const bad = results.filter(item => item.error).length
    console.log(`批次 ${i / batchSize + 1}：${slice.length} 次，失败 ${bad}`)
  }
  writeFileSync(opts.out, `${JSON.stringify(judged, null, 2)}\n`)
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main()
