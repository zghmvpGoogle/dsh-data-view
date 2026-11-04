// Pure checks from client-ui/scripts/board-check.mjs. Importing the script must not launch a browser.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  CHECK_NAMES,
  QUESTIONS,
  blankQuestion,
  boardTitle,
  headersFound,
  invokedDirectly,
  matchCard,
  matchReload,
  matchWidget,
  normalizeText,
  parseArgs,
  readQuestions,
  parseRowCount,
  pickCard,
  pickCardTitle,
  reportOf,
  rerunTimeoutDetail,
  rowsFound,
  sameHeaders,
  sameRows,
  unmetPremise,
  NO_RERUNNABLE_DETAIL,
  parseResultOption,
  sameSignature,
  selectQuestions,
  shotPlan,
  signatureFromExtract,
  switchedResultDetail,
  titleCandidatesFrom,
  titlesEqual,
} from '../../client-ui/scripts/board-check.mjs'

const scriptPath = fileURLToPath(new URL('../../client-ui/scripts/board-check.mjs', import.meta.url))

const table = (headers, rows, countText = '') => signatureFromExtract({ headers, rows, countText })

test('importing the script does not treat it as the program entry', () => {
  assert.equal(invokedDirectly(), false)
  assert.equal(invokedDirectly(''), false)
  assert.equal(invokedDirectly(scriptPath), true)
  assert.equal(invokedDirectly(scriptPath, pathToFileURL(scriptPath).href), true)
  assert.equal(invokedDirectly('/no/such/board-check.mjs', 'file:///no/such/board-check.mjs'), true)
  assert.equal(invokedDirectly('/no/such/other.mjs', pathToFileURL(scriptPath).href), false)
})

test('the four questions and seven check names are the B6.1 list', () => {
  assert.deepEqual(QUESTIONS, [
    { id: 'worst', question: '10 月上旬配送准时率最低的 5 个站点' },
    { id: 'grades', question: '广州 10 月的评级分布' },
    { id: 'diagnose', question: '番禺007站为什么丢分，失分最多的几项是什么' },
    { id: 'reconcile', question: '把本月结果和官方结算表对账，差异按原因分类' },
  ])
  assert.deepEqual(CHECK_NAMES, ['autoOpen', 'matchesCard', 'survivesReload', 'rerunSame', 'saveToBoard', 'noCrossTalk', 'oldNoPopup'])
})

test('normalizeText drops sort arrows and collapses whitespace', () => {
  assert.equal(normalizeText(' 站点 ↕\n得分 ↑ '), '站点 得分')
  assert.equal(normalizeText(null), '')
})

test('parseRowCount prefers 共 N 行, then a bare N 行, else the visible rows', () => {
  assert.equal(parseRowCount('展开其余 40 行\n共 60 行，显示前 20 行', 20), 60)
  assert.equal(parseRowCount('总分最低的站点 60 行', 20), 60)
  assert.equal(parseRowCount('共 12 行，显示前 5 行', 5), 12)
  assert.equal(parseRowCount('对账结果 达标', 5), 5)
  assert.equal(parseRowCount('', 0), 0)
})

test('signatureFromExtract keeps headers, the first three rows, and the declared count', () => {
  const signature = table([' 站点 ↕', '', '得分'], ['甲', ' ', '乙', '丙', '丁'], '共 9 行')
  assert.deepEqual(signature.headers, ['站点', '得分'])
  assert.deepEqual(signature.rows, ['甲', '乙', '丙'])
  assert.deepEqual(signature.allRows, ['甲', '乙', '丙', '丁'])
  assert.equal(signature.rowCount, 9)
})

test('header, row, and signature equality are ordered and exact', () => {
  assert.equal(sameHeaders(['站点', '得分'], ['站点', '得分']), true)
  assert.equal(sameHeaders(['站点', '得分'], ['得分', '站点']), false)
  assert.equal(sameRows(['甲'], ['甲', '乙']), false)
  const left = table(['站点'], ['甲', '乙', '丙'], '5 行')
  const right = table(['站点'], ['甲', '乙', '丙', '丁'], '5 行')
  assert.equal(sameSignature(left, right), true)
  assert.equal(sameSignature(left, table(['站点'], ['甲', '乙', '丙'], '4 行')), false)
  assert.equal(sameSignature(null, right), false)
})

test('headersFound is an ordered subsequence and rowsFound allows a long shared piece', () => {
  assert.equal(headersFound(['站点', '得分'], ['名次', '站点', '区域', '得分']), true)
  assert.equal(headersFound(['得分', '站点'], ['站点', '得分']), false)
  assert.equal(headersFound([], ['站点']), false)
  assert.equal(rowsFound(['番禺007站 82'], ['名次 1 番禺007站 82 分']), true)
  assert.equal(rowsFound(['甲'], ['甲站得分']), false)
  assert.equal(rowsFound([], ['甲']), true)
})

test('titles and card picking', () => {
  assert.equal(titlesEqual(' 对账结果 ', '对账结果'), true)
  assert.equal(titlesEqual('', ''), false)
  assert.equal(titlesEqual('对账结果 · 2026-10', '对账结果'), false)
  assert.deepEqual(titleCandidatesFrom(['对账结果'], '对账结果 · 2026-10\n达标'), ['对账结果', '对账结果 · 2026-10\n达标', '对账结果 ', ' 2026-10', '达标'])
  assert.equal(pickCardTitle('对账结果', ['步骤摘要', '对账结果 · v1', '对账结果']), '对账结果')
  assert.equal(pickCardTitle('对账结果', ['步骤摘要', '对账结果 · v1']), '步骤摘要')
  assert.equal(pickCardTitle('右侧标题', ['', '卡片标题']), '卡片标题')
  const step = { titleCandidates: ['步骤'], tables: [table(['别的'], ['1'])] }
  const titled = { titleCandidates: ['总分最低的站点'], tables: [table(['站点'], ['甲'])] }
  const later = { titleCandidates: ['总分最低的站点'], tables: [table(['站点', '得分'], ['甲'])] }
  assert.equal(pickCard('总分最低的站点', [step, titled, later]), later)
  assert.equal(pickCard('没有', []), null)
})

test('matchCard passes when any titled card contains the panel table', () => {
  const signature = table(['站点', '得分'], ['番禺007站 82', '站乙得分 90 分', '站丙得分 91 分'], '60 行')
  const early = { titleCandidates: ['总分最低的站点'], tables: [table(['别的'], ['无关的一行文字在这里'])] }
  const turnTail = { titleCandidates: ['卡片', '总分最低的站点'], tables: [table(['名次', '站点', '得分'], ['第 1 名 番禺007站 82 分', '前缀 站乙得分 90 分', '前缀 站丙得分 91 分'])] }
  const hit = matchCard('总分最低的站点', signature, [early, turnTail])
  assert.equal(hit.pass, true)
  assert.match(hit.detail, /总分最低的站点/)
  assert.match(hit.detail, /站点 \/ 得分/)
})

test('matchCard names both titles and both header lists when they differ', () => {
  const signature = table(['站点', '得分'], ['番禺007站'], '5 行')
  const card = { titleCandidates: titleCandidatesFrom(['对账结果'], '对账结果\n达标'), tables: [table(['原因', '站点数'], ['假单'])] }
  const miss = matchCard('对账结果 · 2026-10', signature, [card])
  assert.equal(miss.pass, false)
  assert.match(miss.detail, /右侧标题「对账结果 · 2026-10」/)
  assert.match(miss.detail, /卡片标题「对账结果」/)
  assert.match(miss.detail, /右侧表头「站点 \/ 得分」/)
  assert.match(miss.detail, /卡片表头「原因 \/ 站点数」/)
  const sameTable = { titleCandidates: ['步骤摘要'], tables: [signature] }
  const titleOnly = matchCard('对账结果 · 2026-10', signature, [sameTable])
  assert.equal(titleOnly.pass, false)
  assert.match(titleOnly.detail, /右侧标题「对账结果 · 2026-10」/)
  assert.match(titleOnly.detail, /卡片标题「步骤摘要」/)
  assert.deepEqual(matchCard('标题', null, []), { pass: false, detail: '右侧没有表' })
  assert.deepEqual(matchCard('标题', table(['站点'], ['甲']), []), { pass: false, detail: '对话里没有「在右侧查看」' })
})

test('matchCard follows the table, then a loose title', () => {
  const signature = table(['站点', '得分'], ['番禺007站 82', '站乙得分 90 分', '站丙得分 91 分'], '5 行')
  const health = { titleCandidates: ['数据体检卡', '数据体检卡 4 项需注意'], tables: [table(['检查项'], ['期间外 有'])] }
  const titledDecoy = { titleCandidates: ['临时口径 · 5 行', '数据体检卡'], tables: [table(['检查项'], ['空值一行在这里'])] }

  const adHoc = matchCard('临时口径 · 5 行', signature, [titledDecoy, health, { titleCandidates: ['自由查询 临时口径 · 5 行 合成数据 临时口径'], tables: [signature] }])
  assert.equal(adHoc.pass, true, adHoc.detail)

  const reconcile = matchCard('对账结果 · 广州合作商站点考核 2026-10', signature, [health, { titleCandidates: ['对账结果未达标'], tables: [signature] }])
  assert.equal(reconcile.pass, true, reconcile.detail)

  const grades = matchCard('广州 2026-10 评级分布', signature, [{ titleCandidates: ['广州 2026-10 评级分布'], tables: [signature] }, health])
  assert.equal(grades.pass, true, grades.detail)

  const titleMiss = matchCard('广州 2026-10 评级分布', signature, [{ titleCandidates: ['步骤摘要'], tables: [signature] }, health])
  assert.equal(titleMiss.pass, false)
  assert.match(titleMiss.detail, /右侧标题「广州 2026-10 评级分布」/)
  assert.match(titleMiss.detail, /卡片标题「步骤摘要」/)
  assert.doesNotMatch(titleMiss.detail, /数据体检卡/)
})

test('matchCard takes the card whose table matches, not the earlier health card', () => {
  const signature = table(['评级', '站点数'], ['A 级 10 个', 'B 级 20 个', 'C 级 5 个'], '3 行')
  const health = { titleCandidates: ['数据体检卡5 项需注意'], tables: [table(['检查项'], ['期间外 有一行'])] }
  const grades = { titleCandidates: ['广州 2026-10 评级分布'], tables: [signature] }
  const hit = matchCard('广州 2026-10 评级分布', signature, [health, grades])
  assert.equal(hit.pass, true, hit.detail)
  assert.match(hit.detail, /标题「广州 2026-10 评级分布」/)
  assert.doesNotMatch(hit.detail, /数据体检卡/)

  // The tool step and the reply at the end of the turn draw the same table. The reply is last.
  const step = { titleCandidates: ['步骤摘要'], tables: [signature] }
  const reply = { titleCandidates: ['广州 2026-10 评级分布'], tables: [signature] }
  const later = matchCard('广州 2026-10 评级分布', signature, [health, step, reply])
  assert.equal(later.pass, true, later.detail)
  assert.match(later.detail, /标题「广州 2026-10 评级分布」/)
  assert.doesNotMatch(later.detail, /数据体检卡|步骤摘要/)
})

test('matchWidget compares headers and the declared row count', () => {
  const signature = table(['站点', '得分'], ['甲', '乙'], '60 行')
  assert.equal(matchWidget(signature, { headers: ['站点', '得分'], rowCount: 60 }).pass, true)
  const miss = matchWidget(signature, { headers: ['站点'], rowCount: 10 })
  assert.equal(miss.pass, false)
  assert.match(miss.detail, /右侧表头「站点 \/ 得分」60 行/)
  assert.match(miss.detail, /看板表头「站点」10 行/)
  assert.equal(matchWidget(null, { headers: ['站点'], rowCount: 1 }).detail, '第 2 项没有记下表签名')
  assert.equal(matchWidget(signature, { headers: [] }).detail, '看板上没有表')
})

test('matchReload requires the recorded title and table signature', () => {
  const expected = { title: '总分最低的站点', ...table(['站点'], ['甲', '乙', '丙'], '5 行') }
  assert.equal(matchReload(expected, { ...expected }).pass, true)
  assert.equal(matchReload(null, expected).detail, '第 2 项没有记下表签名')
  assert.equal(matchReload(expected, null).detail, '结果标签不在')
  const miss = matchReload(expected, { title: '别的', headers: ['原因'], rows: ['甲'], rowCount: 1 })
  assert.equal(miss.pass, false)
  assert.match(miss.detail, /记下的标题「总分最低的站点」/)
  assert.match(miss.detail, /现在标题「别的」/)
})

test('selectQuestions and parseArgs', () => {
  assert.deepEqual(selectQuestions(undefined).map(item => item.id), ['worst', 'grades', 'diagnose', 'reconcile'])
  assert.deepEqual(selectQuestions('worst, grades').map(item => item.id), ['worst', 'grades'])
  assert.deepEqual(selectQuestions('nope'), [])
  assert.equal(selectQuestions('worst')[0] === QUESTIONS[0], false)

  const defaults = parseArgs([])
  assert.equal(defaults.out, 'board-screenshots')
  assert.equal(defaults.url, process.env.DSA_URL ?? 'http://127.0.0.1:3080')
  assert.equal(defaults.turnMs, 1_200_000)
  assert.equal(defaults.shotsOnly, false)
  assert.equal(defaults.questions.length, 4)

  const picked = parseArgs(['shots', 'http://127.0.0.1:3082', '--only=diagnose', '--turn-minutes=2', '--shots-only'])
  assert.equal(picked.out, 'shots')
  assert.equal(picked.url, 'http://127.0.0.1:3082')
  assert.equal(picked.turnMs, 120_000)
  assert.equal(picked.shotsOnly, true)
  assert.deepEqual(picked.questions.map(item => item.id), ['diagnose'])

  assert.throws(() => parseArgs(['--only']), /--only needs/)
  assert.throws(() => parseArgs(['--only=missing']), /matched no question/)
  assert.throws(() => parseArgs(['--turn-minutes']), /needs a number/)
  assert.throws(() => parseArgs(['--turn-minutes=0']), /positive number/)
  assert.throws(() => parseArgs(['--turn-minutes=abc']), /positive number/)
})

test('parseArgs reads DSA_URL when the url positional is omitted', () => {
  const previous = process.env.DSA_URL
  process.env.DSA_URL = 'http://example.test:9'
  try {
    assert.equal(parseArgs(['out']).url, 'http://example.test:9')
  } finally {
    if (previous === undefined) delete process.env.DSA_URL
    else process.env.DSA_URL = previous
  }
})

test('a grayed rerun names the earlier result, and no rerunnable result has one detail', () => {
  assert.deepEqual(parseResultOption('3. 总分最低的站点（14:44）'), { n: 3, title: '总分最低的站点' })
  assert.deepEqual(parseResultOption(' 1. 对账结果（初稿）（09:05） '), { n: 1, title: '对账结果（初稿）' })
  assert.equal(parseResultOption('总分最低的站点'), null)
  assert.equal(parseResultOption('2. （09:05）'), null)
  assert.equal(switchedResultDetail(2, '评级分布', '数据没有变化。'), '当前结果不能重算，改用第 2 个「评级分布」。数据没有变化。')
  assert.equal(switchedResultDetail(4, '失分最多的几项', ''), '当前结果不能重算，改用第 4 个「失分最多的几项」')
  assert.equal(NO_RERUNNABLE_DETAIL, '本对话没有能重算的结果')
})

test('shot plan and board titles', () => {
  assert.deepEqual(shotPlan(false), [{ width: 1440, height: 1100, dark: false, suffix: '1440' }])
  assert.deepEqual(shotPlan(true).map(shot => shot.suffix), ['1440-dark', '390', '390-dark'])
  assert.equal(boardTitle('worst'), '验收-worst')
})

test('rerunTimeoutDetail quotes status and alert text, each clipped to 200', () => {
  assert.equal(rerunTimeoutDetail('还在算', ''), '等不到「数据没有变化。」；status「还在算」')
  assert.equal(rerunTimeoutDetail('', '失败了'), '等不到「数据没有变化。」；alert「失败了」')
  assert.equal(rerunTimeoutDetail('  ', '  '), '等不到「数据没有变化。」；右侧没有提示')
  const detail = rerunTimeoutDetail('字'.repeat(250), `告警${'警'.repeat(250)}`)
  assert.match(detail, /status「字{200}」/)
  assert.match(detail, /alert「告警警{198}」/)
  assert.equal(detail.includes('字'.repeat(201)), false)
})

test('reportOf lists premise nulls without failing the total, and keeps turnEnded false', () => {
  assert.deepEqual(unmetPremise('autoOpen'), { pass: null, detail: '前提不满足：autoOpen' })
  const row = blankQuestion(QUESTIONS[2])
  for (const name of CHECK_NAMES) row.checks[name] = { pass: true, detail: 'ok' }
  for (const name of ['matchesCard', 'survivesReload', 'rerunSame', 'saveToBoard', 'noCrossTalk']) row.checks[name] = unmetPremise('autoOpen')
  const skipped = reportOf([row])
  assert.equal(skipped.pass, true)
  assert.equal(skipped.questions[0].turnEnded, undefined)
  for (const name of ['matchesCard', 'survivesReload', 'rerunSame', 'saveToBoard', 'noCrossTalk']) {
    assert.equal(skipped.questions[0].checks[name].pass, null)
    assert.equal(skipped.questions[0].checks[name].detail, '前提不满足：autoOpen')
  }

  row.turnEnded = false
  row.checks.autoOpen = { pass: false, detail: '回合结束时右侧结果标签没有打开' }
  const failed = reportOf([row])
  assert.equal(failed.pass, false)
  assert.equal(failed.questions[0].turnEnded, false)
  assert.equal(failed.questions[0].checks.rerunSame.pass, null)
  assert.equal(failed.questions[0].checks.autoOpen.pass, false)
})

test('reportOf keeps a disabled rerun and fails a check that never ran', () => {
  const row = blankQuestion(QUESTIONS[0])
  assert.equal(row.session, '')
  assert.equal(row.signature, null)
  assert.deepEqual(Object.keys(row.checks), CHECK_NAMES)
  assert.equal(row.checks.rerunSame, null)

  row.session = '准时率最低的站点'
  row.signature = { title: '总分最低的站点', headers: ['站点'], rows: ['甲'], allRows: ['甲', '乙'], rowCount: 5 }
  for (const name of CHECK_NAMES) row.checks[name] = { pass: true, detail: 'ok' }
  row.checks.rerunSame = { pass: null, detail: '按钮置灰：模型写的结论，数字不能重算' }
  row.checks.oldNoPopup = null
  const report = reportOf([row])
  assert.equal(report.pass, false)
  assert.deepEqual(report.questions[0].checks.oldNoPopup, { pass: false, detail: '这项没有跑' })
  assert.equal(report.questions[0].checks.rerunSame.pass, null)
  assert.deepEqual(report.questions[0].signature, { title: '总分最低的站点', headers: ['站点'], rows: ['甲'], rowCount: 5 })
  assert.equal('allRows' in report.questions[0].signature, false)

  row.checks.oldNoPopup = { pass: true, detail: '没有弹出' }
  assert.equal(reportOf([row]).pass, true)
  const bare = blankQuestion(QUESTIONS[1])
  const empty = reportOf([bare])
  assert.equal(empty.pass, false)
  assert.equal(empty.questions[0].signature, undefined)
  assert.equal(empty.questions[0].checks.autoOpen.detail, '这项没有跑')
})

test('--questions replaces the built-in list and --only selects from it', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const file = join(mkdtempSync(join(tmpdir(), 'board-q-')), 'q.json')
  writeFileSync(file, JSON.stringify([{ id: 'a', question: '问题甲' }, { id: 'b', question: '问题乙' }]))
  assert.deepEqual(parseArgs([`--questions=${file}`]).questions, [{ id: 'a', question: '问题甲' }, { id: 'b', question: '问题乙' }])
  assert.deepEqual(parseArgs([`--questions=${file}`, '--only=b']).questions.map(q => q.id), ['b'])
  assert.throws(() => parseArgs(['--questions']), /needs a file/)
  assert.throws(() => readQuestions('[]'), /non-empty/)
  assert.throws(() => readQuestions('[{"id":"a"}]'), /id and question/)
  assert.throws(() => readQuestions('[{"id":"a","question":"x"},{"id":"a","question":"y"}]'), /twice/)
})
