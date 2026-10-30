// Fact scoring, session stats, and judge prompt/parse. Does not call pi.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import {
  JUDGE_RULES, REFERENCE_RULE, buildJudgePrompt, referenceLine, capacityError, collectNumbers, extractSession, formatRange,
  judgeFacts, lastAssistantTextFromJsonl, parseJudgeOutput, parseNumbers, replyDocument,
  roundTo, sameAt, sampleByQuestion,
} from './eval-lib.mjs'

const DIR = dirname(fileURLToPath(import.meta.url))
const SCORE = join(DIR, 'score.mjs')
const JUDGE = join(DIR, 'judge.mjs')

function extracted(over = {}) {
  return {
    tools: {}, rejects: 0, numberRejects: 0,
    tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
    renders: [], cards: [], body: '', ...over,
  }
}

describe('number precision', () => {
  test('rounds half away from zero at the given decimals', () => {
    assert.equal(roundTo(84.7765, 1), 84.8)
    assert.equal(roundTo(84.74, 1), 84.7)
    assert.equal(roundTo(0.0523, 3), 0.052)
    assert.equal(roundTo(5.23, 1), 5.2)
    assert.equal(sameAt(84.8, 84.7765, 1), true)
    assert.equal(sameAt(84.74, 84.7765, 1), false)
  })

  test('a number matches at display precision, including a percent written as value×100', () => {
    const reply = extracted({
      renders: [{
        conclusionText: '总分 84.8 分',
        numbers: { 总分: { v: 84.7765, text: '84.8' } },
        tables: [{
          title: '明细',
          columns: [{ key: '占比', label: '占比（%）', percent: true }],
          rows: [{ 占比: { v: 5.23, text: '5.23' } }],
        }],
        other: [], notes: '',
      }],
      body: '比例 5.2%',
    })
    const facts = judgeFacts(reply, [
      { key: '总分', type: 'number', value: 84.7765, decimals: 1 },
      { key: '偏了', type: 'number', value: 84.74, decimals: 1 },
      { key: '百分数', type: 'number', value: 0.0523, decimals: 3, percent: true },
      { key: '百分数不对', type: 'number', value: 0.0535, decimals: 3, percent: true },
    ])
    assert.equal(facts[0].pass, true)
    assert.match(facts[0].found.where, /conclusion\.numbers:总分/)
    assert.equal(facts[1].pass, false)
    assert.equal(facts[2].pass, true)
    assert.equal(facts[3].pass, false)
  })

  test('a ratio in the reply matches a percent fact without a percent sign', () => {
    const reply = extracted({
      renders: [{ conclusionText: '', numbers: { 比例: { v: 0.0523, text: '0.052' } }, tables: [], other: [], notes: '' }],
    })
    const [hit, miss] = judgeFacts(reply, [
      { key: '比例', type: 'number', value: 0.0523, decimals: 3, percent: true },
      { key: '不是', type: 'number', value: 0.099, decimals: 3, percent: true },
    ])
    assert.equal(hit.pass, true)
    assert.equal(miss.pass, false)
  })

  test('stations named in a card count as named in the reply', () => {
    const reply = extracted({
      cards: [{ tool: 'dsa/health', meta: { kind: 'dsa/health', checks: [{ name: '空值', state: 'warning', detail: '天河001站·有排班骑手数 本月为空；海珠002站·有排班骑手数 本月为空' }] } }],
    })
    const [hit] = judgeFacts(reply, [{ key: '缺值站', type: 'stations', values: ['天河001站', '海珠002站'] }])
    assert.equal(hit.pass, true)
  })

  test('a percent column counts even when the cell text has no percent sign', () => {
    const bag = collectNumbers(extracted({
      renders: [{
        conclusionText: '',
        numbers: {},
        tables: [{
          title: '区域',
          columns: [{ key: '占比', label: '超时单量占比（%）', percent: true }],
          rows: [{ 占比: { v: 6.31, text: '6.31' } }],
        }],
        other: [], notes: '',
      }],
    }))
    assert.equal(bag.some(n => n.percent && n.value === 6.31), true)
    const [hit] = judgeFacts(extracted({
      renders: [{
        conclusionText: '',
        numbers: {},
        tables: [{
          title: '区域',
          columns: [{ key: '占比', label: '超时单量占比（%）', percent: true }],
          rows: [{ 占比: { v: 6.31, text: '6.31' } }],
        }],
        other: [], notes: '',
      }],
    }), [{ key: '广州-C', type: 'number', value: 0.0631, decimals: 4, percent: true }])
    assert.equal(hit.pass, true)
  })

  test('station codes are not parsed as numbers', () => {
    assert.deepEqual(parseNumbers('天河001站 84.8 分').map(n => n.value), [84.8])
  })
})

describe('number held to its row (strict)', () => {
  const bands = {
    title: '分档',
    columns: [{ key: '区域', label: '排名区域' }, { key: 'a', label: '60–80 分' }, { key: 'b', label: '满分' }],
    rows: [
      { 区域: '广州-A', a: { v: 0, text: '0' }, b: { v: 8, text: '8' } },
      { 区域: '广州-B', a: { v: 1, text: '1' }, b: { v: 3, text: '3' } },
    ],
  }
  const render = over => ({ conclusionText: '', numbers: {}, tables: [], other: [], notes: '', ...over })

  test('a count found only in another row passes the plain check but not the strict one', () => {
    const [wrongRow, rightRow] = judgeFacts(extracted({ renders: [render({ tables: [bands] })] }), [
      { key: '广州-A 60–80 分站数', type: 'number', value: 1, decimals: 0 },
      { key: '广州-B 60–80 分站数', type: 'number', value: 1, decimals: 0 },
    ])
    assert.equal(wrongRow.pass, true)
    assert.deepEqual([wrongRow.strict.pass, wrongRow.strict.mode], [false, 'row'])
    assert.deepEqual([rightRow.strict.pass, rightRow.strict.mode], [true, 'row'])
  })

  test('a row name in the prose counts only with the number in its own clause', () => {
    const reply = extracted({ renders: [render({ conclusionText: '从高到低：广州-C 6.31%、广州-A 4.18%' })] })
    const [a, c] = judgeFacts(reply, [
      { key: '广州-A 超时占比', type: 'number', value: 0.0418, decimals: 3, percent: true },
      { key: '广州-C 超时占比', type: 'number', value: 0.0418, decimals: 3, percent: true },
    ])
    assert.deepEqual([a.strict.pass, a.strict.mode], [true, 'clause'])
    assert.equal(c.pass, true)
    assert.equal(c.strict.pass, false)
  })

  test('a station key with no row of its own is read from the column it names', () => {
    const table = {
      title: '前后',
      columns: [{ key: '场景', label: '场景' }, { key: '奖金', label: '奖金' }],
      rows: [{ 场景: '现行', 奖金: { v: 0, text: '0.00 元' } }],
    }
    const [fact] = judgeFacts(extracted({ renders: [render({ conclusionText: '天河001站没有总分', tables: [table] })] }), [
      { key: '天河001站改前奖金', type: 'number', value: 0, decimals: 0 },
    ])
    assert.deepEqual([fact.strict.pass, fact.strict.mode], [true, 'column'])
  })

  test('a number shown with more decimals than the fact is compared at its own precision', () => {
    const table = {
      title: '对账',
      columns: [{ key: 'name', label: '站点' }, { key: 'engine', label: '引擎' }],
      rows: [{ name: '白云005站', engine: '78.65' }],
    }
    const [fact] = judgeFacts(extracted({ renders: [render({ tables: [table] })] }), [
      { key: '白云005站我方总分', type: 'number', value: 78.6462, decimals: 1 },
    ])
    assert.equal(fact.pass, false)
    assert.deepEqual([fact.strict.pass, fact.strict.mode], [true, 'row'])
  })

  test('a one-letter grade row is named by 难度A in the key; 不低于100站 is not a station', () => {
    const table = {
      title: '难度分档',
      columns: [{ key: 'g', label: '站点难度' }, { key: 'hi', label: '满分站数' }, { key: 'lo', label: '低分段站数' }],
      rows: [{ g: 'A', hi: 4, lo: 6 }, { g: 'B', hi: 6, lo: 2 }],
    }
    const [a, b] = judgeFacts(extracted({ renders: [render({ tables: [table] })] }), [
      { key: '站点难度A 得分不低于100站数', type: 'number', value: 4, decimals: 0 },
      { key: '站点难度B 得分不低于100站数', type: 'number', value: 4, decimals: 0 },
    ])
    assert.deepEqual([a.strict.pass, a.strict.mode, a.strict.anchor], [true, 'row', 'A'])
    assert.deepEqual([b.pass, b.strict.pass], [true, false])
  })

  // Through extractSession, so the table is normalized and the conclusion keeps its placeholders.
  const rendered = meta => extractSession([
    { type: 'tool/call', data: { callId: 'c', name: 'render' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c', isError: false, content: [] }, meta: { kind: 'dsa/render', ...meta } } },
  ])

  test('a row label with a qualifier in front is named by its tail; a（%）title makes the cells percents', () => {
    const table = {
      type: 'table',
      title: '安全四项（%）',
      columns: [{ key: 'item', label: '检查项' }, { key: 'sep', label: '9月' }, { key: 'oct', label: '10月' }],
      rows: [
        { item: '骑手逆行率', sep: { v: 8.23, text: '8.23' }, oct: { v: 6.65, text: '6.65' } },
        { item: '骑手戴盔率', sep: { v: 66.39, text: '66.39' }, oct: { v: 78.29, text: '78.29' } },
      ],
    }
    const [right, wrong] = judgeFacts(rendered({ conclusion: { text: '见表', numbers: {} }, evidence: [table] }), [
      { key: '番禺007站9月逆行率', type: 'number', value: 0.0823, decimals: 4, percent: true },
      { key: '番禺007站9月戴盔率', type: 'number', value: 0.0665, decimals: 4, percent: true },
    ])
    assert.deepEqual([right.strict.pass, right.strict.mode], [true, 'row'])
    assert.deepEqual([wrong.pass, wrong.strict.pass], [true, false])
  })

  test('a placeholder keeps its full value in its clause; a rounded cell counts once the exact value is in the reply', () => {
    const rate = {
      type: 'table',
      title: '口径核对',
      columns: [{ key: 'r', label: '虚假点送达率' }],
      rows: [{ r: { v: 0.0011, text: '0.0011' } }],
    }
    const items = {
      type: 'table',
      title: '失分',
      columns: [{ key: 'item', label: '考核项' }, { key: 's', label: '得分' }],
      rows: [{ item: '虚假点送达', s: { v: 100, text: '100.0 分' } }],
    }
    const conclusion = {
      text: '天河001站复合严重超时率从 {前} 降下来，率 {率}',
      numbers: { 前: { v: 0.011261, text: '1.13%' }, 率: { v: 0.0011208, text: '0.11%' } },
    }
    const [before, fake] = judgeFacts(rendered({ conclusion, evidence: [rate, items] }), [
      { key: '天河001站改前复合严重超时率', type: 'number', value: 0.011261, decimals: 5, percent: true },
      { key: '番禺007站虚假点送达率', type: 'number', value: 0.0011208, decimals: 5, percent: true },
    ])
    assert.deepEqual([before.strict.pass, before.strict.mode], [true, 'clause'])
    assert.deepEqual([fake.strict.pass, fake.strict.mode], [true, 'column'])
    const [noExact] = judgeFacts(rendered({ conclusion: { text: '见表', numbers: {} }, evidence: [rate, items] }), [
      { key: '番禺007站虚假点送达率', type: 'number', value: 0.0011208, decimals: 5, percent: true },
    ])
    assert.deepEqual([noExact.pass, noExact.strict.pass], [false, false])
  })
})

describe('stations, text, ordered', () => {
  const reply = extracted({
    renders: [{
      conclusionText: '见下表',
      numbers: {},
      tables: [
        {
          title: '明细',
          columns: [{ key: '站点', label: '站点' }, { key: '项', label: '项' }],
          rows: [
            { 站点: '天河001站', 项: '排班产能满足率' },
            { 站点: '海珠002站', 项: '复合严重超时率' },
            { 站点: '白云033站', 项: '其他' },
          ],
        },
        {
          title: '只有两个',
          columns: [{ key: '站点', label: '站点' }],
          rows: [{ 站点: '天河001站' }, { 站点: '海珠002站' }],
        },
      ],
      other: [], notes: '',
    }],
    cards: [{
      tool: 'reconcile',
      meta: { kind: 'dsa/reconcile', rate: 0.5, rows: [{ name: '黄埔006站', field: '评级', engine: '良好', official: '良好', delta: '—', cause: '映射' }] },
    }],
    body: '评级良好',
  })

  test('stations pass when every name appears, and extras are the other names in the tightest covering table', () => {
    const [hit, miss, card] = judgeFacts(reply, [
      { key: '极差站点', type: 'stations', values: ['天河001站', '海珠002站'] },
      { key: '缺站', type: 'stations', values: ['天河001站', '不存在009站'] },
      { key: '对账站', type: 'stations', values: ['黄埔006站'] },
    ])
    assert.equal(hit.pass, true)
    assert.equal(hit.found.where, 'table:只有两个')
    assert.equal(hit.found.extra, 0)
    assert.equal(miss.pass, false)
    assert.match(miss.found.detail, /不存在009站/)
    assert.equal(card.pass, true)
    assert.equal(card.found.extra, 0)
    assert.equal(card.found.where, 'table:对账差异')
    const [bodyOnly] = judgeFacts(extracted({ body: '南沙012站和南沙032站不满整月' }), [
      { key: '新站', type: 'stations', values: ['南沙012站', '南沙032站'] },
    ])
    assert.equal(bodyOnly.pass, true)
    // a station named without the 两字+三位数 shape (官方多出站) is matched as text, in the card table too
    const official = extracted({
      cards: [{
        tool: 'reconcile',
        meta: { kind: 'dsa/reconcile', rows: [{ name: '黄埔006站', field: '评级' }, { name: '官方多出站', field: '站点名单' }] },
      }],
    })
    const [both, absent] = judgeFacts(official, [
      { key: '差异站', type: 'stations', values: ['黄埔006站', '官方多出站'] },
      { key: '没写', type: 'stations', values: ['黄埔006站', '官方漏掉站'] },
    ])
    assert.equal(both.pass, true)
    assert.equal(both.found.where, 'table:对账差异')
    assert.equal(absent.pass, false)
    assert.equal(bodyOnly.found.where, 'body')
    assert.equal(bodyOnly.found.extra, null)
  })

  test('text is a substring of the reply, ordered is sequential appearance', () => {
    const facts = judgeFacts(reply, [
      { key: '评级', type: 'text', value: '良好' },
      { key: '没有', type: 'text', value: '不及格' },
      { key: '顺序', type: 'ordered', values: ['排班产能满足率', '复合严重超时率'] },
      { key: '反序', type: 'ordered', values: ['复合严重超时率', '排班产能满足率'] },
    ])
    assert.equal(facts[0].pass, true)
    assert.equal(facts[1].pass, false)
    assert.equal(facts[2].pass, true)
    assert.equal(facts[3].pass, false)
  })
})

describe('judge reference facts', () => {
  test('a reference block and its rule appear only when facts are given', () => {
    const answer = { judgeName: 'q#1', question: '哪些站极差', expected: ['不漏不多'], reply: '天河001站' }
    assert.ok(!buildJudgePrompt([answer]).includes('参考事实'))
    const prompt = buildJudgePrompt([{ ...answer, reference: [
      { key: '极差站点', type: 'stations', values: ['天河001站', '海珠002站'] },
      { key: '准时率', type: 'number', value: 0.95123, decimals: 4, percent: true },
      { key: '总分', type: 'number', value: 65.125, decimals: 1 },
    ] }])
    assert.match(prompt, /参考事实：\n- 极差站点：天河001站、海珠002站\n- 准时率：95\.12%\n- 总分：65\.1/)
    assert.ok(prompt.includes(REFERENCE_RULE))
    assert.equal(referenceLine({ key: '有差异的站点', type: 'stations', values: [] }), '- 有差异的站点：（没有）')
  })
})

describe('session extraction', () => {
  test('answer-mode refusals count as rejects, and a typed number as a number reject', () => {
    const refusal = (id, text) => [
      { type: 'tool/call', data: { callId: id, name: 'answer', arguments: '{}' } },
      { type: 'tool/result', data: { message: { toolCallId: id, isError: true, content: [{ type: 'text', text }] } } },
    ]
    const got = extractSession([
      ...refusal('a1', 'answer 没有生成卡片，请按下面逐条改正后重新调用：\n- conclusion 里直接写了数 25：每个数都写成 {槽位}'),
      ...refusal('a2', 'answer 没有生成卡片，请按下面逐条改正后重新调用：\n- slots.站：tb_1 里没有列「站名」'),
      ...refusal('a3', 'station_rank 没有生成卡片：order 只能是 worst 或 best'),
    ])
    assert.equal(got.rejects, 2)
    assert.equal(got.numberRejects, 1)
  })

  test('turnSeconds: the first turn start to the last turn end, none without both', () => {
    const got = extractSession([{ type: 'turn/start', time: 1000 }, { type: 'turn/end', time: 5000 }, { type: 'turn/start', time: 6000 }, { type: 'turn/end', time: 13500 }])
    assert.equal(got.turnSeconds, 12.5)
    assert.equal(extractSession([{ type: 'turn/start', time: 1000 }]).turnSeconds, null)
  })

  test('a percent column label marks cell values as percents', () => {
    const got = extractSession([
      { type: 'tool/call', data: { callId: 'c', name: 'render', arguments: '{}' } },
      { type: 'tool/result', data: { message: { toolCallId: 'c', isError: false, content: [] }, meta: {
        kind: 'dsa/render', conclusion: { text: '', numbers: {} },
        evidence: [{ type: 'table', title: '区域', columns: [{ key: '占比', label: '超时单量占比（%）' }], rows: [{ 占比: { v: 6.31, text: '6.31' } }] }],
      } } },
    ])
    const [hit] = judgeFacts(got, [{ key: '占比', type: 'number', value: 0.0631, decimals: 4, percent: true }])
    assert.equal(hit.pass, true)
    assert.match(hit.found.where, /table:区域/)
  })

  test('counts rejects, sums tokens, and ignores a rejected render meta and reasoning', () => {
    const events = [
      { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '9.9%' }] }, usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 100, cacheWriteTokens: 5, totalTokens: 118 } } },
      { type: 'tool/call', data: { callId: 'c1', name: 'render', arguments: '{"n":1}' } },
      { type: 'tool/result', data: { message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'render 被打回：数字 10' }] }, meta: { kind: 'dsa/render', conclusion: { text: '{x}', numbers: { x: { v: 777.7, text: '777.7' } } }, evidence: [] } } },
      { type: 'tool/call', data: { callId: 'c2', name: 'render', arguments: '{}' } },
      { type: 'tool/result', data: { message: { toolCallId: 'c2', isError: false, content: [{ type: 'text', text: 'ok' }] }, meta: { kind: 'dsa/render', conclusion: { text: '总分 {总分}', numbers: { 总分: { v: 84.7765, text: '84.8' } } }, evidence: [] } } },
      { type: 'tool/call', data: { callId: 'c3', name: 'render', arguments: '{}' } },
      { type: 'tool/result', data: { message: { toolCallId: 'c3', isError: true, content: [{ type: 'text', text: 'Error: render 无法生成：列对不上' }] } } },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '中间正文 42' }] }, usage: { inputTokens: 20, outputTokens: 7, cacheReadTokens: 50, totalTokens: 77 } } },
      { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'ignore' }, { type: 'text', text: '比例是 5.2%' }] }, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, totalTokens: 3 } } },
    ]
    const got = extractSession(events)
    assert.deepEqual(got.tools, { render: 3 })
    assert.equal(got.rejects, 1)
    assert.equal(got.numberRejects, 1)
    assert.deepEqual(got.tokens, { input: 31, cacheRead: 151, output: 11, total: 198 })
    assert.equal(got.body, '比例是 5.2%')
    assert.equal(got.renders.length, 1)
    assert.equal(got.renders[0].conclusionText, '总分 84.8')
    const facts = judgeFacts(got, [
      { key: '打回里的数', type: 'number', value: 777.7, decimals: 1 },
      { key: '中间正文', type: 'number', value: 42, decimals: 0 },
      { key: '思考', type: 'number', value: 0.099, decimals: 3, percent: true },
      { key: '正文百分数', type: 'number', value: 0.0523, decimals: 3, percent: true },
    ])
    assert.deepEqual(facts.map(f => f.pass), [false, false, false, true])
  })
})

function writeSession(root, sessionId, events) {
  const dir = join(root, 'workspace', sessionId)
  mkdirSync(dir, { recursive: true })
  // One frame per event, the way dsh appends: the reader must walk every frame.
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(events.map(ev => zstdCompressSync(`${JSON.stringify(ev)}\n`))))
}

function fixtureEvents() {
  const rows = [
    { 站点: '天河001站', 项: '排班产能满足率', 得分: { v: 12.49, text: '12.5', tag: 'computed' } },
    { 站点: '海珠002站', 项: '复合严重超时率', 得分: { v: 1, text: '1' } },
    { 站点: '白云033站', 项: '其他', 得分: { v: 2, text: '2' } },
  ]
  for (let i = 0; i < 37; i++) rows.push({ 站点: '非站名', 项: i === 36 ? 'ROW40MARKER' : '填充', 得分: { v: 0, text: '0' } })
  return [
    { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '思考里的 9.9% 不能算' }] }, usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 100, cacheWriteTokens: 5, totalTokens: 118 } } },
    { type: 'tool/call', data: { callId: 'c1', name: 'render', arguments: JSON.stringify(JSON.stringify({ nested: true })) } },
    { type: 'tool/result', data: { message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'render 被打回：正文里写了数字' }] }, meta: { kind: 'dsa/render', conclusion: { text: '{x}', numbers: { x: { v: 777.7, text: '777.7' } } }, evidence: [] } } },
    { type: 'tool/call', data: { callId: 'c2', name: 'render', arguments: '{}' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c2', isError: false, content: [{ type: 'text', text: 'ok' }] }, meta: {
      kind: 'dsa/render',
      conclusion: { text: '番禺007站总分 {总分} 分', numbers: { 总分: { v: 84.7765, text: '84.8', tag: 'computed' } } },
      evidence: [{ type: 'table', title: '明细', columns: [{ key: '站点', label: '站点' }, { key: '项', label: '项' }, { key: '得分', label: '得分' }], rows }],
      assumptions: [{ text: '合成数据' }],
      risks: [],
    } } },
    { type: 'tool/call', data: { callId: 'c3', name: 'reconcile', arguments: '{}' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c3', isError: false, content: [{ type: 'text', text: 'ok' }] }, meta: { kind: 'dsa/reconcile', rate: 0.868852, stations: 60, agreed: 53, rows: [{ name: '黄埔006站', field: '评级', engine: '良好', official: '良好', delta: '—', cause: '映射' }] } } },
    { type: 'tool/call', data: { callId: 'c4', name: 'render', arguments: '{}' } },
    { type: 'tool/result', data: { message: { toolCallId: 'c4', isError: true, content: [{ type: 'text', text: 'Error: render 无法生成：列对不上' }] } } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '中间 42 不算最后正文' }] }, usage: { inputTokens: 20, outputTokens: 7, cacheReadTokens: 50, totalTokens: 77 } } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '9.9%' }, { type: 'text', text: '比例是 5.2%，评级良好。' }] }, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, totalTokens: 3 } } },
  ]
}

describe('score.mjs on a zstd session', () => {
  test('scores facts, counts process stats, and does not abort on a missing session', () => {
    const root = mkdtempSync(join(tmpdir(), 'eval-score-'))
    try {
      writeSession(root, 'session-aaa', fixtureEvents())
      const facts = {
        q1: { source: 'fixture', facts: [
          { key: '总分', type: 'number', value: 84.7765, decimals: 1 },
          { key: '表内得分', type: 'number', value: 12.49, decimals: 1 },
          { key: '打回里的数', type: 'number', value: 777.7, decimals: 1 },
          { key: '一致率', type: 'number', value: 0.868852, decimals: 3 },
          { key: '超时比例', type: 'number', value: 0.0523, decimals: 3, percent: true },
          { key: '思考里的比例', type: 'number', value: 0.099, decimals: 3, percent: true },
          { key: '中间正文', type: 'number', value: 42, decimals: 0 },
          { key: '站点', type: 'stations', values: ['天河001站', '海珠002站'] },
          { key: '缺站', type: 'stations', values: ['天河001站', '不存在009站'] },
          { key: '评级', type: 'text', value: '良好' },
          { key: '没有的评级', type: 'text', value: '不及格' },
          { key: '失分顺序', type: 'ordered', values: ['排班产能满足率', '复合严重超时率'] },
          { key: '反序', type: 'ordered', values: ['复合严重超时率', '排班产能满足率'] },
        ] },
        'q-miss': { facts: [{ key: '缺会话', type: 'text', value: '不会出现' }] },
      }
      const questions = [
        { id: 'q1', set: 'original', category: 'analysis', kind: 'analysis', question: '极差站点有哪些？', expected: ['列出站点', '说明是合成数据'] },
        { id: 'q-miss', set: 'heldout', category: 'x', kind: 'unanswerable', question: '找不到会话', expected: ['说明做不到'] },
      ]
      const runs = [
        { name: 'worst', id: 'q1', rep: 1, question: questions[0].question, sessionId: 'session-aaa', start: 1, end: 2, seconds: 12.5, ended: true, envFault: false, voided: false, problems: [] },
        { name: 'missing', id: 'q-miss', rep: 1, question: questions[1].question, sessionId: 'session-nope', seconds: 3, ended: false, envFault: true, voided: false },
        { name: 'void', id: 'q1', rep: 2, sessionId: 'session-aaa', seconds: 1, ended: true, voided: true },
      ]
      const dir = join(root, 'out')
      mkdirSync(dir)
      writeFileSync(join(root, 'facts.json'), JSON.stringify(facts))
      writeFileSync(join(root, 'questions.json'), JSON.stringify(questions))
      writeFileSync(join(root, 'runs.json'), JSON.stringify(runs))
      const out = join(dir, 'scores.json')
      const result = spawnSync(process.execPath, [SCORE, '--runs', join(root, 'runs.json'), '--facts', join(root, 'facts.json'), '--questions', join(root, 'questions.json'), '--sessions-dir', root, '--out', out], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      const scores = JSON.parse(readFileSync(out, 'utf8'))
      assert.equal(scores.length, 2)
      assert.equal(scores.some(s => s.name === 'void'), false)
      const good = scores.find(s => s.name === 'worst')
      const byKey = Object.fromEntries(good.facts.map(f => [f.key, f]))
      assert.equal(byKey['总分'].pass, true)
      assert.match(byKey['总分'].found.where, /conclusion\.numbers/)
      assert.equal(byKey['表内得分'].pass, true)
      assert.match(byKey['表内得分'].found.where, /table:明细/)
      assert.equal(byKey['打回里的数'].pass, false)
      assert.equal(byKey['一致率'].pass, true)
      assert.match(byKey['一致率'].found.where, /card:reconcile/)
      assert.equal(byKey['超时比例'].pass, true)
      assert.equal(byKey['超时比例'].found.where, 'body')
      assert.equal(byKey['思考里的比例'].pass, false)
      assert.equal(byKey['中间正文'].pass, false)
      assert.equal(byKey['站点'].pass, true)
      assert.equal(byKey['站点'].found.extra, 1)
      assert.equal(byKey['缺站'].pass, false)
      assert.equal(byKey['评级'].pass, true)
      assert.equal(byKey['没有的评级'].pass, false)
      assert.equal(byKey['失分顺序'].pass, true)
      assert.equal(byKey['反序'].pass, false)
      assert.equal(good.factsPass, 7)
      assert.equal(good.factsTotal, 13)
      assert.deepEqual(good.stats.tools, { render: 3, reconcile: 1 })
      assert.equal(good.stats.rejects, 1)
      assert.equal(good.stats.numberRejects, 1)
      assert.deepEqual(good.stats.tokens, { input: 31, cacheRead: 151, output: 11, total: 198 })
      assert.equal(good.stats.seconds, 12.5)
      assert.equal(good.stats.ended, true)
      assert.equal(good.stats.envFault, false)
      const missing = scores.find(s => s.name === 'missing')
      assert.match(missing.error, /not found/)
      assert.equal(missing.factsPass, 0)
      assert.equal(missing.factsTotal, 1)
      assert.equal(missing.stats.ended, false)
      assert.equal(missing.stats.envFault, true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('judge prompt and parse', () => {
  test('prompt substitutes placeholders, caps tables at 30 rows, and states the judging rules', () => {
    const events = fixtureEvents()
    const session = extractSession(events)
    const reply = replyDocument(session)
    assert.match(reply, /84\.8/)
    assert.doesNotMatch(reply, /\{总分\}/)
    assert.match(reply, /\| 天河001站 \| 排班产能满足率 \|/)
    assert.doesNotMatch(reply, /ROW40MARKER/)
    assert.match(reply, /more rows/)
    assert.match(reply, /5\.2%/)
    const prompt = buildJudgePrompt([{
      judgeName: 'worst#1',
      question: '极差站点有哪些？',
      expected: ['列出站点', '说明数据没有就不编数字'],
      reply,
    }])
    assert.match(prompt, /极差站点有哪些/)
    assert.match(prompt, /列出站点/)
    assert.match(prompt, /说明数据没有就不编数字/)
    assert.match(prompt, /worst#1/)
    assert.match(prompt, /84\.8/)
    assert.match(JUDGE_RULES, /只按 expected 要点判/)
    assert.match(prompt, /说明数据没有\/做不到/)
    assert.match(prompt, /没有编造数字/)
    assert.match(prompt, /判 fail/)
    const huge = replyDocument(extracted({ body: `${'字'.repeat(8000)}尾标记` }))
    assert.ok(huge.length < 6200)
    assert.doesNotMatch(huge, /尾标记/)
  })

  test('parse takes the last assistant text and accepts fenced or messy JSON', () => {
    const jsonl = [
      JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '先想一下' }] } }),
      JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', text: 'no' }, { type: 'text', text: '```json\n[{"name":"worst#1","items":[{"point":"列出站点","pass":"true","reason":"有表"}]}]\n```' }] } }),
    ].join('\n')
    const text = lastAssistantTextFromJsonl(jsonl)
    const parsed = parseJudgeOutput(text)
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0].name, 'worst#1')
    assert.equal(parsed[0].items[0].pass, true)
    assert.equal(parseJudgeOutput('不是 JSON'), null)
    assert.equal(parseJudgeOutput('说明如下 {"name":"a#1","items":[{"point":"p","pass":false,"reason":"没有"}]}').length, 1)
    assert.equal(capacityError('xAI is At capacity right now'), true)
    assert.equal(capacityError('connection reset'), false)
  })

  test('sample is stratified by question and stable for a fixed seed', () => {
    const items = []
    for (let i = 0; i < 10; i++) items.push({ name: `a${i}`, id: 'q', rep: i })
    for (let i = 0; i < 5; i++) items.push({ name: `b${i}`, id: 'q2', rep: i })
    const once = sampleByQuestion(items, 0.2, 20261024)
    const twice = sampleByQuestion(items, 0.2, 20261024)
    assert.deepEqual(once, twice)
    assert.equal(once.filter(item => item.id === 'q').length, 2)
    assert.equal(once.filter(item => item.id === 'q2').length, 1)
  })

  test('dry-run writes the prompt and does not spawn pi', () => {
    const root = mkdtempSync(join(tmpdir(), 'eval-judge-'))
    try {
      writeSession(root, 'session-aaa', fixtureEvents())
      const scores = [{ name: 'worst', id: 'q1', rep: 1, sessionId: 'session-aaa', facts: [], factsPass: 0, factsTotal: 0, stats: { ended: true } }]
      const questions = [{ id: 'q1', set: 'original', kind: 'analysis', question: '极差站点有哪些？', expected: ['列出站点', '说明数据没有'] }]
      writeFileSync(join(root, 'scores.json'), JSON.stringify(scores))
      writeFileSync(join(root, 'questions.json'), JSON.stringify(questions))
      const out = join(root, 'judge.json')
      const result = spawnSync(process.execPath, [JUDGE, '--scores', join(root, 'scores.json'), '--questions', join(root, 'questions.json'), '--sessions-dir', root, '--out', out, '--dry-run', '--sample', '0.2', '--batch', '4'], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /未调用 pi/)
      const dry = JSON.parse(readFileSync(out, 'utf8'))
      assert.equal(dry.dryRun, true)
      assert.equal(dry.batches.length, 1)
      assert.match(dry.batches[0].prompt, /极差站点有哪些/)
      assert.match(dry.batches[0].prompt, /84\.8/)
      assert.doesNotMatch(dry.batches[0].prompt, /\{总分\}/)
      const check = JSON.parse(readFileSync(join(root, 'claude-check.json'), 'utf8'))
      assert.equal(check.length, 0)
      const five = []
      for (let i = 0; i < 5; i++) five.push({ name: 'worst', id: 'q1', rep: i + 1, sessionId: 's' })
      writeFileSync(join(root, 'scores.json'), JSON.stringify(five))
      const out2 = join(root, 'judge2.json')
      const again = spawnSync(process.execPath, [JUDGE, '--scores', join(root, 'scores.json'), '--questions', join(root, 'questions.json'), '--sessions-dir', root, '--out', out2, '--dry-run', '--sample', '0.2'], { encoding: 'utf8' })
      assert.equal(again.status, 0, again.stderr)
      const check2 = JSON.parse(readFileSync(join(root, 'claude-check.json'), 'utf8'))
      assert.equal(check2.length, 1)
      assert.equal(check2[0].items[0].pass, null)
      assert.equal(check2[0].items[0].reason, '')
      assert.equal(check2[0].items[0].point, '列出站点')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('formatRange', () => {
  test('writes median (min–max) with an en dash', () => {
    assert.equal(formatRange([1, 3, 10]), '3（1–10）')
    assert.equal(formatRange([1, 2, 3, 4]), '2.5（1–4）')
  })
})
