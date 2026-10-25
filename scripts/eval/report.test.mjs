// Report medians, agreement, and the 80% rule. Does not call pi.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildReport } from './eval-lib.mjs'

const REPORT = join(dirname(fileURLToPath(import.meta.url)), 'report.mjs')

function runItem({ name, id, rep = 1, tools = 1, rejects = 0, numberRejects = 0, tokens = 10000, seconds = 10, ended = true, factsPass = 1, factsTotal = 1, error = undefined, voided = false }) {
  return {
    name, id, rep, sessionId: `${name}-${rep}`, voided,
    error,
    facts: [], factsPass, factsTotal,
    stats: {
      tools: { render: tools }, toolCalls: tools, rejects, numberRejects,
      tokens: { input: 0, cacheRead: 0, output: 0, total: tokens },
      seconds, ended, envFault: false,
    },
  }
}

function judgeItem(score, points, pass = true) {
  return {
    name: score.name, id: score.id, rep: score.rep, sessionId: score.sessionId,
    items: points.map(point => ({ point, pass, reason: pass ? 'ok' : 'no' })),
  }
}

const questions = [
  { id: 'q-med', set: 'original', category: 'a', kind: 'analysis', question: '中位数题', expected: ['要点'] },
  { id: 'q-end', set: 'heldout', category: 'a', kind: 'unanswerable', question: '没结束', expected: ['要点'] },
  { id: 'q-miss', set: 'heldout', category: 'a', kind: 'unanswerable', question: '缺会话', expected: ['要点'] },
]

describe('report', () => {
  test('median and range, unfinished and missing count as wrong, voided is dropped', () => {
    const scores = [
      runItem({ name: 'a', id: 'q-med', rep: 1, tools: 1, rejects: 0, numberRejects: 1, tokens: 10000, seconds: 10, factsPass: 2, factsTotal: 2 }),
      runItem({ name: 'a', id: 'q-med', rep: 2, tools: 3, rejects: 2, numberRejects: 1, tokens: 30000, seconds: 20, factsPass: 1, factsTotal: 2 }),
      runItem({ name: 'a', id: 'q-med', rep: 3, tools: 10, rejects: 4, numberRejects: 1, tokens: 50000, seconds: 40, factsPass: 0, factsTotal: 2 }),
      runItem({ name: 'b', id: 'q-end', tools: 5, tokens: 20000, seconds: 8, ended: false, factsPass: 1, factsTotal: 1 }),
      runItem({ name: 'c', id: 'q-miss', tools: 0, tokens: 0, seconds: 1, factsPass: 0, factsTotal: 1, error: 'session not found' }),
      runItem({ name: 'voided', id: 'q-void', tools: 999, tokens: 9990000, voided: true }),
    ]
    const judge = [
      judgeItem(scores[0], ['要点']),
      judgeItem(scores[1], ['要点']),
      judgeItem(scores[2], ['要点']),
      judgeItem(scores[3], ['要点']),
    ]
    const report = buildReport({ scores, judge, questions })
    assert.equal(report.split('\n')[0], '以下结果来自合成数据，不是真实经营结果')
    assert.match(report, /\| q-med \| 3 \| 3（1–10） \| 2（0–4） \| 1（1–1） \| 3（1–5） \| 20（10–40） \| 50%（0%–100%） \| 50%（0%–100%） \| 100%（100%–100%） \| 1\/3 \| 1\/3 \|/)
    assert.match(report, /\| q-end \| 1 \|/)
    assert.match(report, /\| q-end \| 1 \| .* \| 0\/1 \|/)
    assert.match(report, /\| q-miss \| 1 \| .* \| 0\/1 \|/)
    assert.doesNotMatch(report, /q-void/)
    assert.match(report, /\| original \| 3 \|/)
    assert.match(report, /\| heldout \| 2 \| .* \| 0\/2 \|/)
    assert.match(report, /\| analysis \| 3 \|/)
    assert.match(report, /\| unanswerable \| 2 \|/)
    assert.doesNotMatch(report, /pi 判分不作数/)
  })

  test('agreement at 80% keeps pi; below 80% switches to human-judged answers only', () => {
    const keep = runItem({ name: 'flow', id: 'q', factsPass: 1, factsTotal: 1 })
    const questions80 = [{ id: 'q', set: 'original', kind: 'analysis', question: '题', expected: ['p1', 'p2', 'p3', 'p4', 'p5'] }]
    const judge = [judgeItem(keep, questions80[0].expected, true)]
    const check = [{
      name: 'flow', id: 'q', rep: 1, sessionId: keep.sessionId,
      items: [
        { point: 'p1', pass: true, reason: '' },
        { point: 'p2', pass: true, reason: '' },
        { point: 'p3', pass: true, reason: '' },
        { point: 'p4', pass: true, reason: '' },
        { point: 'p5', pass: false, reason: '没说' },
      ],
    }]
    const at80 = buildReport({ scores: [keep], judge, check, questions: questions80 })
    assert.match(at80, /一致率：4\/5/)
    assert.doesNotMatch(at80, /pi 判分不作数/)
    assert.match(at80, /100%（100%–100%）/)
    assert.match(at80, /1\/1/)
    assert.match(at80, /flow \/ p5：pi 通过，人工 不通过/)
    assert.doesNotMatch(at80, /flow \/ p1/)

    const lowQ = [{ id: 'q', set: 'original', kind: 'analysis', question: '题', expected: ['a', 'b', 'c', 'd'] }]
    const judged = runItem({ name: 'flow', id: 'q', rep: 1 })
    const unjudged = runItem({ name: 'other', id: 'q', rep: 2 })
    const lowJudge = [judgeItem(judged, lowQ[0].expected, true), judgeItem(unjudged, lowQ[0].expected, true)]
    const lowCheck = [{
      name: 'flow', id: 'q', rep: 1, sessionId: judged.sessionId,
      items: [
        { point: 'a', pass: true, reason: '' },
        { point: 'b', pass: false, reason: '' },
        { point: 'c', pass: false, reason: '' },
        { point: 'd', pass: false, reason: '' },
      ],
    }]
    const below = buildReport({ scores: [judged, unjudged], judge: lowJudge, check: lowCheck, questions: lowQ })
    assert.match(below, /一致率：1\/4/)
    assert.match(below, /pi 判分不作数，改用人工判/)
    assert.match(below, /25%（25%–25%）/)
    assert.match(below, /\| q \| 2 \|/)
    assert.match(below, /0\/2/)
    assert.doesNotMatch(below, /62\.5%/)
  })

  test('strict facts give their own fact rate and correct count', () => {
    const run = { ...runItem({ name: 'a', id: 'q-med', factsPass: 2, factsTotal: 2 }), factsStrictPass: 1 }
    const report = buildReport({ scores: [run], judge: [judgeItem(run, ['要点'], true)], questions })
    assert.match(report, /\| q-med \| 1 \| .* \| 100%（100%–100%） \| 50%（50%–50%） \| 100%（100%–100%） \| 1\/1 \| 0\/1 \|/)
  })

  test('below 80%, a full human judgment covers the runs the sample did not', () => {
    const q = [{ id: 'q', set: 'original', kind: 'analysis', question: '题', expected: ['a', 'b'] }]
    const one = runItem({ name: 'one', id: 'q', rep: 1 })
    const two = runItem({ name: 'two', id: 'q', rep: 2 })
    const judge = [judgeItem(one, q[0].expected, true), judgeItem(two, q[0].expected, true)]
    const item = (run, a, b) => ({
      name: run.name, id: 'q', rep: run.rep, sessionId: run.sessionId,
      items: [{ point: 'a', pass: a, reason: '' }, { point: 'b', pass: b, reason: '' }],
    })
    const check = [item(one, false, false)]
    const human = [item(one, false, false), item(two, true, true)]
    const report = buildReport({ scores: [one, two], judge, check, human, questions: q })
    assert.match(report, /一致率：0\/2/)
    assert.match(report, /pi 判分不作数，改用人工判/)
    assert.match(report, /\| q \| 2 \| .* \| 50%（0%–100%） \| 1\/2 \| 1\/2 \|/)
  })

  test('with a human judgment and no pi judge, every point is the human one', () => {
    const q = [{ id: 'q', set: 'original', kind: 'analysis', question: '题', expected: ['a', 'b'] }]
    const one = runItem({ name: 'one', id: 'q', rep: 1 })
    const two = runItem({ name: 'two', id: 'q', rep: 2 })
    const item = (run, a, b) => ({
      name: run.name, id: 'q', rep: run.rep, sessionId: run.sessionId,
      items: [{ point: 'a', pass: a, reason: '' }, { point: 'b', pass: b, reason: '' }],
    })
    const report = buildReport({ scores: [one, two], judge: null, human: [item(one, true, false), item(two, true, true)], questions: q })
    assert.match(report, /要点全部由 Claude 人工判/)
    assert.match(report, /\| q \| 2 \| .* \| 75%（50%–100%） \| 1\/2 \| 1\/2 \|/)
    assert.doesNotMatch(report, /抽查一致率/)
  })

  test('cli writes the same report', () => {
    const root = mkdtempSync(join(tmpdir(), 'eval-report-'))
    try {
      const scores = [runItem({ name: 'a', id: 'q-med', tools: 3, tokens: 20000 })]
      const judge = [judgeItem(scores[0], ['要点'])]
      writeFileSync(join(root, 'scores.json'), JSON.stringify(scores))
      writeFileSync(join(root, 'judge.json'), JSON.stringify(judge))
      writeFileSync(join(root, 'questions.json'), JSON.stringify(questions))
      const out = join(root, 'report.md')
      const result = spawnSync(process.execPath, [REPORT, '--scores', join(root, 'scores.json'), '--judge', join(root, 'judge.json'), '--questions', join(root, 'questions.json'), '--out', out], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      const text = readFileSync(out, 'utf8')
      assert.equal(text.split('\n')[0], '以下结果来自合成数据，不是真实经营结果')
      assert.match(text, /3（3–3）/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
