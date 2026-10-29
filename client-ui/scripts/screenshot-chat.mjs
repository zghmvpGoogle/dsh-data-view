// Screenshot the conversation cards: one new session per prompt, the finished turn shot top to bottom, and the
// page text of the conversation saved beside the shots (<name>-<width>.txt) for reviewing the reply.
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/screenshot-chat.mjs <outDir> [url] [--width=1440] [--height=1100] [--dark] [--only=analysis,import] [--no-expand] [--turn-minutes=10]
// --no-expand shoots the turn as the user first sees it (tool groups left as they are); a tall --height fits a turn in one shot.
// --set=headers runs the header-lineage acceptance flows (docs/next-optimization-plan.md §14.4) on a synthetic warehouse.
// --lineage clicks every table header of the turn and every formula reference below it down to the data source, and
// writes <name>-lineage.json: one tree per header, with headers that cannot be clicked and dead links listed.
// --open=<会话标题> skips the prompt and checks a session that already exists (name: the --only flow, or "open").
// --questions=<file> replaces the built-in flows with a JSON array of {id, question}. --repeat=N runs each question
// N times (a new session each time; output name <id>-r<k>). --runs (default <outDir>/runs.json) is rewritten after
// every run; without --resume an existing runs file is an error. --sessions-dir overrides ~/.dsh/sessions.
// --resume skips a finished (id, rep) and reruns one voided environment fault. Two environment faults in a row stop
// the batch. Runs go round by round. --after-run=<command> runs a shell command after each run. Omit these flags and
// nothing below changes.
// Needs `scripts/dsh/run.sh` running (real DeepSeek model, CLAUDE.md), and `playwright` resolvable from the working directory
// (run it from the dsh checkout). Nothing is approved unless --approve is given; without it a flow that asks for approval stops at the prompt.
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { buildRun, matchSession, planResume, retryCount, sessionFaultReason } from './eval-runs.mjs'

const argv = process.argv.slice(2)
const flags = Object.fromEntries(argv.filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true] }))
const [outArg, urlArg] = argv.filter(a => !a.startsWith('--'))
const out = resolve(outArg ?? 'chat-screenshots')
const url = urlArg ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080'
const WIDTH = Number(flags.width ?? 1440)
const HEIGHT = Number(flags.height ?? 1100)
const DARK = Boolean(flags.dark)
const EXPAND = !flags['no-expand']
const TURN_MS = Number(flags['turn-minutes'] ?? 10) * 60_000
// --approve answers every dsh approval prompt of the turn with 允许一次 (e.g. mapping_save); the count goes to the log.
const APPROVE = flags.approve === true
const suffix = `${WIDTH}${DARK ? '-dark' : ''}`

/** The conversation flows: what an analyst asks in each. */
const FLOWS = [
  ['analysis', '分析 10 月上旬准时率低分站点'],
  ['import', '导入上海考核方案'],
  ['reconcile', '广州 10 月对账'],
  ['diagnose', '番禺七站为什么丢分，怎么升级'],
  ['objection', '准时率不该再扣虚假单'],
  ['diff', '对比广州和深圳的方案'],
]
/** Header-lineage acceptance: the 4 starters, diagnose, simulate, reconcile, a metric change, a free SQL question. */
const HEADER_FLOWS = [
  ['starter-worst', '本月考核结果里哪些站点是极差？主要扣在哪些考核项？'],
  ['starter-distribution', '配送准时率在各排名区域的得分分布'],
  ['starter-health', '给本月的数据做一次体检'],
  ['starter-reconcile', '把本月结果和官方结算表对账，差异按原因分类'],
  ['diagnose', '番禺007站为什么丢分？失分最多的几项是什么'],
  ['simulate', '天河001站如果超时单量少 50 单，总分、评级和奖金会怎么变？'],
  ['reconcile', '广州 10 月对账，只看总分有差异的站点'],
  ['proposal', '准时率不该再扣虚假单，帮我提一个修改'],
  ['sql', '查一下数仓里各排名区域 10 月超时单量占推配单量的比例，按比例从高到低'],
]
const flows = flags.set === 'headers' ? HEADER_FLOWS : FLOWS
const LINEAGE = Boolean(flags.lineage)
const only = typeof flags.only === 'string' ? new Set(flags.only.split(',')) : null

// Opt-in. --open keeps the single-session path even if a batch flag is also present.
const batch = typeof flags.open !== 'string' && (
  flags.questions !== undefined || flags.repeat !== undefined || flags.runs !== undefined
  || Boolean(flags.resume) || flags['sessions-dir'] !== undefined
)
const runsPath = typeof flags.runs === 'string' ? resolve(flags.runs) : join(out, 'runs.json')
const sessionsDir = typeof flags['sessions-dir'] === 'string'
  ? resolve(flags['sessions-dir'])
  : join(homedir(), '.dsh', 'sessions')
let batchPlan = null
if (batch) batchPlan = prepareBatch()

const require = createRequire(join(process.cwd(), 'noop.js'))
const { chromium } = require('playwright')
mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ locale: 'zh-CN', colorScheme: DARK ? 'dark' : 'light', viewport: { width: WIDTH, height: HEIGHT } })
const problems = []
page.on('pageerror', error => { problems.push(`pageerror: ${error.message}`) })
page.on('console', message => { if (message.type() === 'error' && !/favicon|Failed to load resource/.test(message.text())) problems.push(`console: ${message.text().slice(0, 200)}`) })

async function say(text) {
  const composer = page.locator('[contenteditable]').last()
  await composer.click()
  // A fresh dsh home asks for a workspace on the first click; take the default one.
  const picker = page.getByText('选择工作区目录', { exact: true })
  if (await picker.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
    await page.getByRole('button', { name: '打开', exact: true }).click()
    await picker.waitFor({ state: 'hidden', timeout: 10000 })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    await page.locator('[contenteditable]').last().click()
  }
  await page.keyboard.type(text)
  await page.getByRole('button', { name: '发送消息' }).click()
}

/** Open every collapsed tool group so the tool cards are in the shot. */
async function expandTools() {
  for (const button of await page.getByRole('button', { name: /已调用工具/ }).all()) {
    if ((await button.getAttribute('aria-expanded')) === 'false') await button.click().catch(() => {})
  }
  await page.waitForTimeout(500)
}

/** Shoot the conversation scroller page by page, top to bottom. */
/** Wait for the turn to end; with --approve, click 允许一次 whenever dsh asks. */
async function turnEnded() {
  const send = page.getByRole('button', { name: '发送消息' })
  if (!APPROVE) return send.waitFor({ state: 'visible', timeout: TURN_MS }).then(() => true, () => false)
  const until = Date.now() + TURN_MS
  while (Date.now() < until) {
    if (await send.isVisible().catch(() => false)) return true
    const allow = page.getByRole('button', { name: '允许一次' }).first()
    if (await allow.isVisible().catch(() => false)) {
      await allow.click().catch(() => {})
      console.log('approved once')
    }
    await page.waitForTimeout(2000)
  }
  return false
}

async function shootTurn(name) {
  // The conversation scroller: the tallest element that scrolls vertically.
  const handle = await page.evaluateHandle(() => {
    let best = null
    for (const el of document.querySelectorAll('*')) {
      const style = getComputedStyle(el)
      if (!/(auto|scroll)/.test(style.overflowY) || el.scrollHeight <= el.clientHeight + 40) continue
      if (!best || el.scrollHeight > best.scrollHeight) best = el
    }
    return best
  }).then(h => h.asElement())
  const total = handle ? await handle.evaluate(el => el.scrollHeight) : 0
  const view = handle ? await handle.evaluate(el => el.clientHeight) : 0
  const pages = handle && view > 0 ? Math.min(8, Math.ceil(total / view)) : 1
  for (let i = 0; i < pages; i++) {
    if (handle) await handle.evaluate((el, top) => { el.scrollTop = top }, i * view)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(out, `${name}-${suffix}-${i + 1}.png`) })
  }
  process.stdout.write(`saved ${name} (${pages})\n`)
}

const DEAD = /读不到计算方式|指标库里没有这一列对应的对象/
const MAX_DEPTH = 10
const MAX_NODES = 80

/** What the open popover shows at the current step. */
async function readStep(dialog) {
  await dialog.locator('h3').first().waitFor({ timeout: 8000 }).catch(() => {})
  return dialog.evaluate(el => {
    const head = el.querySelector('header')
    const status = [...el.querySelectorAll('p')].map(p => p.textContent ?? '').find(text => /读不到|没有这一列|正在读取/.test(text)) ?? null
    const refs = [...el.querySelectorAll('button[title^="查看「"]')].map(b => b.textContent ?? '')
    const stops = [...el.querySelectorAll('span[title="已在上一层打开"]')].map(b => b.textContent ?? '')
    const chips = [...el.querySelectorAll('button[class*="chip"]')].map(b => b.textContent ?? '')
    const formula = el.querySelector('[aria-label^="公式："]')?.getAttribute('aria-label')?.slice(3) ?? null
    const source = [...el.querySelectorAll('h4')].some(h => (h.textContent ?? '').startsWith('数据来源'))
    const sourceLine = source ? [...el.querySelectorAll('section')].map(sec => sec.textContent ?? '').find(text => text.startsWith('数据来源'))?.slice(0, 400) ?? null : null
    return {
      kind: head?.querySelector('span')?.textContent ?? null,
      name: el.querySelector('h3')?.textContent ?? null,
      formula, status, source, sourceLine, refs, chips, stops,
    }
  })
}

/** Depth-first from the open step: every formula reference and input chip, back by the breadcrumb. */
async function walk(dialog, depth, budget, dead, path) {
  const step = await readStep(dialog)
  budget.n += 1
  const node = { ...step, children: [] }
  const where = [...path, step.name ?? '?'].join(' › ')
  if (!step.name || (step.status && DEAD.test(step.status))) dead.push(`${where}: ${step.status ?? '弹层没有内容'}`)
  if (!step.refs.length && !step.chips.length && !step.source && /工具计算|模型计算|查询列/.test(step.kind ?? '') && !/文字/.test(step.kind ?? '')) {
    dead.push(`${where}: ${step.kind}到这一层就断了，没有可点的项也没有数据来源`)
  }
  // a formula item shown as not clickable must be one already open above (a cycle stop); anything else is dead
  const bare = text => text.replace(/（[^（）]*）$/u, '').trim()
  for (const stop of step.stops) {
    if (![...path, step.name ?? ''].some(name => bare(name) === bare(stop))) dead.push(`${where}: 「${stop}」点不开`)
  }
  if (depth >= MAX_DEPTH) return node
  const targets = [...step.refs.map((text, i) => ({ text, sel: 'button[title^="查看「"]', i })), ...step.chips.map((text, i) => ({ text, sel: 'button[class*="chip"]', i }))]
  for (const target of targets) {
    if (budget.n >= MAX_NODES) { node.truncated = true; break }
    const crumbs = () => dialog.locator('nav[aria-label="溯源路径"] button').count().catch(() => 0)
    const before = await crumbs()
    await dialog.locator(target.sel).nth(target.i).click()
    await page.waitForTimeout(250)
    node.children.push({ ...(await walk(dialog, depth + 1, budget, dead, [...path, step.name ?? '?'])), via: { sel: target.sel, i: target.i } })
    // back to this step
    const back = dialog.locator('nav[aria-label="溯源路径"] button').nth(before)
    if (await back.count()) { await back.click(); await page.waitForTimeout(200) } else if (before > 0 || depth > 0) dead.push(`${where}: 打开「${target.text}」后回不到上一层`)
  }
  return node
}

/** The path to the deepest step of a tree, preferring one that ends at a data source. */
function deepestPath(tree) {
  let best = { path: [], depth: -1, source: false }
  const visit = (node, path) => {
    const better = (node.source && !best.source) || (node.source === best.source && path.length > best.depth)
    if (better) best = { path, depth: path.length, source: node.source }
    node.children.forEach(child => visit(child, [...path, child.via]))
  }
  visit(tree, [])
  return best
}

// A table, or the line of column names a narrow card shows above its stacked rows (data-column-heads).
const TABLES = 'table, [data-column-heads]'
const HEADS = 'thead th, [data-column-head]'
const signatureOf = el => (el.matches('table')
  ? `${el.querySelector('thead')?.textContent ?? ''}|${el.querySelector('tbody tr')?.textContent ?? ''}`
  : `${el.textContent ?? ''}|${el.nextElementSibling?.firstElementChild?.textContent ?? ''}`)

/** Reopen the header whose tree goes deepest, click down to that step and shoot the popover. */
async function shootDeepest(name, report) {
  const ranked = report.headers.map(header => ({ header, ...deepestPath(header.tree) }))
    .sort((a, b) => Number(b.source) - Number(a.source) || b.depth - a.depth)
  const pick = ranked[0]
  if (!pick) return
  const { signature, tabId, h } = pick.header.at
  if (tabId) { await page.locator(`[id="${tabId}"]`).click().catch(() => {}); await page.waitForTimeout(400) }
  const tables = page.locator(TABLES)
  let found = null
  for (let i = 0; i < await tables.count() && !found; i++) {
    if (!(await tables.nth(i).isVisible().catch(() => false))) continue
    const sig = await tables.nth(i).evaluate(signatureOf).catch(() => '')
    if (sig === signature) found = tables.nth(i)
  }
  if (!found) { process.stdout.write(`popover ${name}: 找不到「${pick.header.label}」所在的表\n`); return }
  const trigger = found.locator(HEADS).nth(h).locator('button[aria-haspopup="dialog"]').first()
  await trigger.scrollIntoViewIfNeeded().catch(() => {})
  await trigger.click()
  const dialog = page.locator('[role="dialog"]').last()
  await dialog.waitFor({ timeout: 5000 }).catch(() => {})
  for (const step of pick.path) {
    await dialog.locator(step.sel).nth(step.i).click()
    await page.waitForTimeout(300)
  }
  await dialog.locator('h3').first().waitFor({ timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(out, `${name}-${suffix}-popover.png`) })
  process.stdout.write(`popover ${name}: 「${pick.header.label}」点了 ${pick.depth} 层${pick.source ? '，到数据来源' : ''}\n`)
  await page.keyboard.press('Escape')
}

/** Every header of every table in the conversation, the tables behind evidence tabs included: clickable, and its tree to the leaves. */
async function clickThrough(name) {
  const report = { headers: [], unclickable: [], dead: [] }
  const seen = new Set()
  const checkTables = async scope => {
    const tables = scope.locator(TABLES)
    const count = await tables.count()
    for (let t = 0; t < count; t++) {
      const table = tables.nth(t)
      if (!(await table.isVisible().catch(() => false))) continue
      const signature = await table.evaluate(signatureOf).catch(() => '')
      if (seen.has(signature)) continue
      seen.add(signature)
      const number = seen.size
      // the evidence tab that shows this table, to come back to it for the popover shot
      const tabId = await table.evaluate(el => el.closest('[role="tabpanel"]')?.getAttribute('aria-labelledby') ?? null).catch(() => null)
      const title = await table.evaluate(el => {
        const tab = el.closest('[role="tabpanel"]')
        if (tab) return document.getElementById(tab.getAttribute('aria-labelledby') ?? '')?.textContent ?? ''
        return el.closest('section,article,figure')?.querySelector('h2,h3,h4,figcaption')?.textContent ?? ''
      }).catch(() => '')
      const heads = table.locator(HEADS)
      const n = await heads.count()
      for (let h = 0; h < n; h++) {
        const th = heads.nth(h)
        const label = (await th.innerText().catch(() => '')).replace(/[↕\n]/g, '').trim()
        const trigger = th.locator('button[aria-haspopup="dialog"]')
        if (!(await trigger.count())) { report.unclickable.push(`表 ${number}「${title}」列「${label}」`); continue }
        await trigger.first().scrollIntoViewIfNeeded().catch(() => {})
        await trigger.first().click()
        const dialog = page.locator('[role="dialog"]').last()
        if (!(await dialog.waitFor({ timeout: 5000 }).then(() => true, () => false))) { report.dead.push(`表 ${number} 列「${label}」：点击后没有弹层`); continue }
        const dead = []
        const tree = await walk(dialog, 0, { n: 0 }, dead, [`表 ${number}「${title}」`])
        report.headers.push({ table: number, title, label, tree, at: { signature, tabId, h } })
        report.dead.push(...dead)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(200)
      }
    }
  }
  await checkTables(page)
  // evidence tabs show one table at a time
  const tabs = page.locator('[role="tab"][aria-controls]')
  for (let i = 0; i < await tabs.count(); i++) {
    const tab = tabs.nth(i)
    if ((await tab.getAttribute('aria-selected')) === 'true') continue
    await tab.scrollIntoViewIfNeeded().catch(() => {})
    await tab.click().catch(() => {})
    await page.waitForTimeout(400)
    const panel = await tab.getAttribute('aria-controls')
    if (panel) await checkTables(page.locator(`[id="${panel}"]`))
  }
  await shootDeepest(name, report)
  writeFileSync(join(out, `${name}-lineage.json`), `${JSON.stringify({ ...report, headers: report.headers.map(({ at, ...header }) => header) }, null, 2)}\n`)
  const leaves = []
  const visit = node => { if (!node.children.length) leaves.push(node.kind ?? '?'); node.children.forEach(visit) }
  report.headers.forEach(header => visit(header.tree))
  const kinds = Object.entries(leaves.reduce((acc, kind) => ({ ...acc, [kind]: (acc[kind] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join('、')
  process.stdout.write(`lineage ${name}: ${report.headers.length} 个表头可点，${report.unclickable.length} 个不可点，${report.dead.length} 处断链；叶子：${kinds || '无'}\n`)
  for (const line of [...report.unclickable.map(u => `  不可点：${u}`), ...report.dead.map(d => `  断链：${d}`)]) process.stdout.write(`${line}\n`)
}

if (batch) await runBatch()
else {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '新建会话' }).first().waitFor({ timeout: 30000 })
  if (typeof flags.open === 'string') {
    const name = only ? [...only][0] : 'open'
    // a narrow window starts with the sidebar closed, and an older session sits under 展开其余 N 个会话
    const title = page.getByText(flags.open, { exact: true }).first()
    if (!(await title.isVisible())) await page.getByRole('button', { name: '打开侧边栏' }).first().click().catch(() => {})
    await page.waitForTimeout(500)
    // each click shows a few more sessions
    for (let i = 0; i < 20 && !(await title.isVisible()); i++) {
      const more = page.getByText(/^展开其余 \d+ 个会话$/).first()
      if (!(await more.isVisible().catch(() => false))) break
      await more.click()
      await page.waitForTimeout(400)
    }
    await title.click()
    const collapse = page.getByRole('button', { name: '收起侧边栏' }).first()
    if (WIDTH < 768 && await collapse.isVisible().catch(() => false)) await collapse.click()
    await page.mouse.move(WIDTH - 2, HEIGHT / 2)
    await page.getByRole('button', { name: '发送消息' }).waitFor({ timeout: 30_000 }).catch(() => {})
    await page.waitForTimeout(3000)
    if (EXPAND) await expandTools()
    if (LINEAGE) await clickThrough(name)
    await shootTurn(name)
  }
  for (const [name, prompt] of typeof flags.open === 'string' ? [] : flows) {
    if (only && !only.has(name)) continue
    await page.getByRole('button', { name: '新建会话' }).first().click()
    await page.waitForTimeout(800)
    await say(prompt)
    // The turn has ended when the stop button has come and gone and no 深度求索中 indicator is left.
    await page.getByRole('button', { name: '停止生成' }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {})
    const ended = await turnEnded()
    await page.getByText(/深度求索中/).first().waitFor({ state: 'hidden', timeout: 60_000 }).catch(() => {})
    await page.waitForTimeout(1500)
    if (!ended) problems.push(`${name}: the turn had not ended after ${TURN_MS / 60_000} minutes (waiting for approval?)`)
    if (EXPAND) await expandTools()
    if (LINEAGE) await clickThrough(name)
    await shootTurn(name)
    const text = await page.locator('main').first().innerText().catch(() => page.locator('body').innerText())
    writeFileSync(join(out, `${name}-${suffix}.txt`), text)
  }
}
if (problems.length) process.stdout.write(`${problems.join('\n')}\n`)
await browser.close()

function fail(message) {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

function oneLine(error) {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/\s+/g, ' ').slice(0, 300)
}

function loadQuestions(path) {
  let data
  try { data = JSON.parse(readFileSync(path, 'utf8')) }
  catch (error) { fail(`--questions: ${error.message}`) }
  if (!Array.isArray(data)) fail('--questions must be a JSON array')
  return data.map((item, index) => {
    if (!item || typeof item.id !== 'string' || item.id === '' || typeof item.question !== 'string') {
      fail(`--questions[${index}] needs a non-empty string id and a string question`)
    }
    return [item.id, item.question]
  })
}

function repeatCount() {
  if (flags.repeat === undefined) return 1
  const n = Number(flags.repeat)
  if (!Number.isInteger(n) || n < 1) fail('--repeat must be a positive integer')
  return n
}

function questionList() {
  if (flags.questions === undefined) return flows
  if (typeof flags.questions !== 'string') fail('--questions needs a file')
  return loadQuestions(resolve(flags.questions))
}

function writeRuns(items) {
  mkdirSync(dirname(runsPath), { recursive: true })
  writeFileSync(runsPath, `${JSON.stringify(items, null, 2)}\n`)
}

function readRuns() {
  if (!existsSync(runsPath)) return []
  let data
  try { data = JSON.parse(readFileSync(runsPath, 'utf8')) }
  catch (error) { fail(`runs file: ${error.message}`) }
  if (!Array.isArray(data)) fail('runs file is not a JSON array')
  return data
}

function prepareBatch() {
  if (flags.runs !== undefined && typeof flags.runs !== 'string') fail('--runs needs a file')
  if (flags['sessions-dir'] !== undefined && typeof flags['sessions-dir'] !== 'string') fail('--sessions-dir needs a directory')
  const repeat = repeatCount()
  const named = flags.repeat !== undefined
  const tasks = []
  // Round by round (every question once, then again), so a slow hour of the provider is spread over the questions.
  const questions = questionList().filter(([id]) => !only || only.has(id))
  for (let rep = 1; rep <= repeat; rep++) {
    for (const [id, question] of questions) tasks.push({ id, rep, question, name: named ? `${id}-r${rep}` : id })
  }
  if (!flags.resume && existsSync(runsPath)) fail(`runs file already exists: ${runsPath} (pass --resume to continue)`)
  const planned = planResume(flags.resume ? readRuns() : [], tasks)
  if (planned.pending.length === 0) {
    process.stdout.write('nothing to run\n')
    process.exit(0)
  }
  if (planned.voided) writeRuns(planned.runs)
  return planned
}

// A hung origin is the service being down; don't wait out the OS connect timeout.
async function originGetFault(pageUrl) {
  let origin
  try { origin = new URL(pageUrl).origin }
  catch (error) { return `origin GET failed: ${oneLine(error)}` }
  try {
    const response = await fetch(origin, { signal: AbortSignal.timeout(15_000) })
    await response.body?.cancel?.()
    if (response.status >= 500) return `origin GET ${response.status}`
    return null
  } catch (error) {
    return `origin GET failed: ${oneLine(error)}`
  }
}

async function runOne(task, runs) {
  const before = problems.length
  const start = new Date()
  const reasons = []
  let ended = false
  let sent = false
  try {
    await page.getByRole('button', { name: '新建会话' }).first().click()
  } catch (error) {
    reasons.push(`new session failed: ${oneLine(error)}`)
  }
  if (!reasons.length) {
    await page.waitForTimeout(800)
    await say(task.question)
    sent = true
    // The turn has ended when the stop button has come and gone and no 深度求索中 indicator is left.
    await page.getByRole('button', { name: '停止生成' }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {})
    ended = await turnEnded()
    await page.getByText(/深度求索中/).first().waitFor({ state: 'hidden', timeout: 60_000 }).catch(() => {})
    await page.waitForTimeout(1500)
    if (!ended) problems.push(`${task.name}: the turn had not ended after ${TURN_MS / 60_000} minutes (waiting for approval?)`)
    if (EXPAND) await expandTools()
    if (LINEAGE) await clickThrough(task.name)
    await shootTurn(task.name)
    const text = await page.locator('main').first().innerText().catch(() => page.locator('body').innerText())
    writeFileSync(join(out, `${task.name}-${suffix}.txt`), text)
  }
  const end = new Date()
  // After the wait, including a turn that never ended: a stopped service often hangs the page,
  // and the timeout itself is a model problem, not this check.
  const origin = await originGetFault(url)
  if (origin) reasons.push(origin)
  let sessionId = null
  let retries = 0
  if (sent) {
    const matched = matchSession(sessionsDir, task.question, start.getTime())
    sessionId = matched?.sessionId ?? null
    retries = matched ? retryCount(matched.events) : 0
    const sessionReason = matched ? sessionFaultReason(matched.events) : null
    if (sessionReason) reasons.push(sessionReason)
  }
  const item = buildRun({
    name: task.name, id: task.id, rep: task.rep, question: task.question, sessionId, start, end, ended,
    envFault: reasons.length > 0, faultReason: reasons.length ? reasons.join('; ') : null,
    retries, problems: problems.slice(before),
  })
  runs.push(item)
  writeRuns(runs)
  // e.g. move the proposal files a run wrote, so the next conversation does not find them
  if (typeof flags['after-run'] === 'string') {
    try { execSync(flags['after-run'], { stdio: 'inherit' }) } catch (error) { process.stdout.write(`after-run failed: ${oneLine(error)}\n`) }
  }
  if (item.envFault) process.stdout.write(`env fault ${item.name}: ${item.faultReason}\n`)
  return item.envFault
}

async function runBatch() {
  const runs = batchPlan.runs
  let loadReason = null
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '新建会话' }).first().waitFor({ timeout: 30000 })
  } catch (error) {
    loadReason = `page load failed: ${oneLine(error)}`
  }
  if (loadReason) {
    // Nothing was asked, so no run is recorded: the service is not up yet.
    process.stdout.write(`stopped: ${loadReason}; start the service and rerun with --resume\n`)
    await browser.close()
    process.exit(1)
  }
  let streak = 0
  for (const task of batchPlan.pending) {
    const fault = await runOne(task, runs)
    streak = fault ? streak + 1 : 0
    if (streak >= 2) {
      process.stdout.write('stopped: 2 consecutive environment faults; restart the service and rerun with --resume\n')
      await browser.close()
      process.exit(1)
    }
  }
}
