// Session-log matching, provider-fault detection, and --resume rules for screenshot-chat batch runs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildRun, matchSession, planResume, retryCount, sessionFaultReason } from '../../client-ui/scripts/eval-runs.mjs'

const START = Date.parse('2026-10-24T00:00:00.000Z')

function writeLog(root, { dirName, id, question, mtime, extra = [], content }) {
  const sessionDir = join(root, 'ws', dirName)
  mkdirSync(sessionDir, { recursive: true })
  const body = content ?? [{ type: 'text', text: question }]
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id }),
    JSON.stringify({ type: 'user/message', data: { content: body, source: { kind: 'user' } } }),
    ...extra.map(event => JSON.stringify(event)),
  ]
  const plain = join(sessionDir, 'plain.jsonl')
  const dest = join(sessionDir, 'session.v4.jsonl.zstd')
  writeFileSync(plain, `${lines.join('\n')}\n`)
  execFileSync('zstd', ['-q', '-f', '-o', dest, plain])
  rmSync(plain)
  const at = new Date(mtime)
  utimesSync(dest, at, at)
  return dest
}

function tempSessions() {
  return mkdtempSync(join(tmpdir(), 'dsa-eval-runs-'))
}

test('matchSession finds the session id from the header when the first user message is the question', () => {
  const root = tempSessions()
  try {
    writeLog(root, { dirName: 'session-dir', id: 'session-from-header', question: '分析准时率', mtime: START + 5_000 })
    // A decoy outside session-* and an older non-match must not win.
    mkdirSync(join(root, 'ws', 'notes'), { recursive: true })
    writeFileSync(join(root, 'ws', 'notes', 'session.v4.jsonl.zstd'), 'nope')
    const matched = matchSession(root, '分析准时率', START)
    assert.equal(matched.sessionId, 'session-from-header')
    assert.equal(matched.events[0].type, 'session')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('matchSession returns null when nothing matches', () => {
  const root = tempSessions()
  try {
    writeLog(root, { dirName: 'session-old', id: 'session-old', question: '分析准时率', mtime: START - 5_000 })
    writeLog(root, { dirName: 'session-other', id: 'session-other', question: '另一题', mtime: START + 5_000 })
    assert.equal(matchSession(root, '分析准时率', START), null)
    assert.equal(matchSession(root, '没有的题', START), null)
    assert.equal(matchSession(join(root, 'missing'), '分析准时率', START), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('matchSession takes the newest log whose first user message equals the question', () => {
  const root = tempSessions()
  try {
    writeLog(root, { dirName: 'session-early', id: 'session-early', question: '广州对账', mtime: START + 2_000 })
    writeLog(root, { dirName: 'session-late', id: 'session-late', question: '广州对账', mtime: START + 9_000 })
    // Newer, but a different question: must not hide the older match, and must not be chosen.
    writeLog(root, { dirName: 'session-newer-other', id: 'session-newer-other', question: '别的', mtime: START + 20_000 })
    // The question only appears as a later user/message; the first one is runtime context.
    writeLog(root, {
      dirName: 'session-context-first', id: 'session-context-first', question: 'runtime context',
      mtime: START + 30_000,
      extra: [{ type: 'user/message', data: { content: [{ type: 'text', text: '广州对账' }] } }],
    })
    assert.equal(matchSession(root, '广州对账', START).sessionId, 'session-late')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('matchSession returns a null session id when the newest match has no session header', () => {
  const root = tempSessions()
  try {
    const sessionDir = join(root, 'ws', 'session-bad')
    mkdirSync(sessionDir, { recursive: true })
    const plain = join(sessionDir, 'plain.jsonl')
    const dest = join(sessionDir, 'session.v4.jsonl.zstd')
    writeFileSync(plain, `${JSON.stringify({ type: 'user/message', data: { content: '广州对账' } })}\n`)
    execFileSync('zstd', ['-q', '-f', '-o', dest, plain])
    utimesSync(dest, new Date(START + 4_000), new Date(START + 4_000))
    const matched = matchSession(root, '广州对账', START)
    assert.equal(matched.sessionId, null)
    assert.equal(matched.events.length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a provider API error event is an environment fault; a model-output error is not', () => {
  const provider = [{
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { code: 'SERVER', message: 'overloaded', status: 503 } } },
  }]
  assert.match(sessionFaultReason(provider), /provider API error \(SERVER\): overloaded/)
  const network = [{
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { code: 'TRANSPORT', message: 'DeepSeek Messages transport failed' } } },
  }]
  assert.match(sessionFaultReason(network), /network error \(TRANSPORT\)/)
  // a retried failure the turn recovered from is counted, not a fault
  const recovered = [
    { type: 'llm/retry', data: { failure: { code: 'RATE_LIMIT', message: 'slow down' } } },
    { type: 'llm/retry', data: { failure: { code: 'MALFORMED_RESPONSE', message: 'bad json' } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  assert.equal(sessionFaultReason(recovered), null)
  assert.equal(retryCount(recovered), 1)
  assert.equal(sessionFaultReason([{
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { code: 'MALFORMED_RESPONSE', message: 'tool input is invalid JSON' } } },
  }]), null)
  assert.equal(sessionFaultReason([{ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }]), null)
  assert.equal(sessionFaultReason([{
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'too long' } } },
  }]), null)
  assert.equal(sessionFaultReason([]), null)
})

test('planResume skips a clean run, voids one fault, and does not rerun two faults', () => {
  const tasks = [
    { id: 'a', rep: 1, name: 'a-r1' },
    { id: 'a', rep: 2, name: 'a-r2' },
    { id: 'b', rep: 1, name: 'b' },
    { id: 'c', rep: 1, name: 'c' },
    { id: 'd', rep: 1, name: 'd' },
  ]
  const runs = [
    { id: 'a', rep: 1, envFault: false, voided: false },
    { id: 'a', rep: 2, envFault: true, voided: false, faultReason: 'origin GET 502' },
    { id: 'b', rep: 1, envFault: true, voided: true },
    { id: 'b', rep: 1, envFault: true, voided: false },
    { id: 'c', rep: 1, envFault: true, voided: true },
    { id: 'c', rep: 1, envFault: false, voided: false },
    { id: 'd', rep: 1, envFault: true, voided: true },
  ]
  const plan = planResume(runs, tasks)
  assert.deepEqual(plan.pending.map(task => `${task.id}:${task.rep}`), ['a:2', 'd:1'])
  assert.equal(plan.voided, true)
  assert.equal(plan.runs.find(run => run.id === 'a' && run.rep === 2).voided, true)
  assert.equal(runs.find(run => run.id === 'a' && run.rep === 2).voided, false)
  assert.equal(plan.runs.find(run => run.id === 'b' && run.envFault && run.voided === false).voided, false)
  assert.deepEqual(plan.runs.filter(run => run.id === 'c').map(run => run.voided), [true, false])
  const fresh = planResume([], [{ id: 'a', rep: 1 }])
  assert.equal(fresh.pending.length, 1)
  assert.equal(fresh.voided, false)
})

test('buildRun assembles the runs.json row', () => {
  const start = new Date('2026-10-24T00:00:00.000Z')
  const end = new Date('2026-10-24T00:01:30.500Z')
  const problems = ['console: x']
  const item = buildRun({
    name: 'analysis-r1', id: 'analysis', rep: 1, question: '分析准时率',
    sessionId: undefined, start, end, ended: true, envFault: false, faultReason: 'ignored', problems,
  })
  assert.deepEqual(item, {
    name: 'analysis-r1',
    id: 'analysis',
    rep: 1,
    question: '分析准时率',
    sessionId: null,
    start: '2026-10-24T00:00:00.000Z',
    end: '2026-10-24T00:01:30.500Z',
    seconds: 90.5,
    ended: true,
    envFault: false,
    faultReason: null,
    voided: false,
    retries: 0,
    problems: ['console: x'],
  })
  problems.push('later')
  assert.deepEqual(item.problems, ['console: x'])
  const fault = buildRun({
    name: 'analysis-r2', id: 'analysis', rep: 2, question: '分析准时率',
    sessionId: 'session-1', start, end, ended: false, envFault: true,
    faultReason: 'origin GET 503', problems: [],
  })
  assert.equal(fault.envFault, true)
  assert.equal(fault.faultReason, 'origin GET 503')
  assert.equal(fault.sessionId, 'session-1')
  assert.equal(fault.ended, false)
  assert.equal(fault.voided, false)
})
