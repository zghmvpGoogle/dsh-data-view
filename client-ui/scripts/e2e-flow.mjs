// End-to-end flow in dsh web: 导入 → 确认 → 计算 → 查看计算过程 → 导出, with a screenshot of each step.
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/e2e-flow.mjs <outDir> [url] [--keep]
// Needs `scripts/dsh/run.sh` running (dsh web with the dsa bundle and the scripted model) and `playwright`
// resolvable from the working directory (run it from the dsh checkout, or set NODE_PATH).
// 确认 applies a real decision proposal under dsh approval, which rewrites data/library and runs the library
// checks (tests/library, about a second). Unless --keep is given the script then restores data/library to HEAD and deletes the demo
// proposal, review and run files, so `git status data/` is clean afterwards.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const argv = process.argv.slice(2)
const keep = argv.includes('--keep')
const [outArg, urlArg] = argv.filter(a => !a.startsWith('--'))
const out = resolve(outArg ?? 'e2e-screenshots')
const url = urlArg ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080'
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const MINUTE = 60_000

const require = createRequire(join(process.cwd(), 'noop.js'))
const { chromium } = require('playwright')

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1500, height: 1000 } })
const problems = []
page.on('pageerror', error => { problems.push(`pageerror: ${error.message}`) })
page.on('console', message => { if (message.type() === 'error' && !/favicon|Failed to load resource/.test(message.text())) problems.push(`console: ${message.text().slice(0, 200)}`) })

const log = message => { process.stdout.write(`${message}\n`) }
const shot = async name => { await page.waitForTimeout(300); await page.screenshot({ path: join(out, `${name}.png`) }); log(`saved ${name}.png`) }

/** Type a prompt into the composer and send it. */
async function say(text) {
  const composer = page.locator('[contenteditable]').last()
  await composer.click()
  // A fresh dsh home has no workspace yet: clicking the composer asks for a directory; take the default one.
  const picker = page.getByText('选择工作区目录', { exact: true })
  if (await picker.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
    await page.getByRole('button', { name: '打开', exact: true }).click()
    await picker.waitFor({ state: 'hidden', timeout: 10000 })
    await page.keyboard.press('Escape') // the workspace menu opens after the pick
    await page.waitForTimeout(500)
    await page.locator('[contenteditable]').last().click()
  }
  await page.keyboard.type(text)
  await page.getByRole('button', { name: '发送消息' }).click()
}

/** Wait until the turn the last prompt started has ended (the composer shows the send button again). */
async function turnDone(timeout = 3 * MINUTE) {
  await page.getByRole('button', { name: '发送消息' }).waitFor({ state: 'visible', timeout })
}

let failure
try {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '新建会话' }).first().waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: '新建会话' }).first().click()
  await page.waitForTimeout(800)

  // 1. 导入: the import pipeline runs as a dry run and answers with the audit card.
  await say('导入上海考核方案')
  const importCard = page.locator('[data-dsa-card="dsa/import"]').first()
  await importCard.waitFor({ timeout: 4 * MINUTE })
  await turnDone()
  assert.ok(await importCard.isVisible(), 'the import card is shown')
  log('ok 导入: scheme_import dry run card')
  await shot('flow-1-import')

  // 2. 确认: an objection becomes a proposal; confirming it asks dsh for approval; approving applies it and runs the tests.
  await say('准时率不该再扣虚假单')
  const pending = page.locator('[data-proposal][data-status="pending"]').first()
  await pending.waitFor({ timeout: 2 * MINUTE })
  await turnDone()
  await shot('flow-2a-proposal')
  const proposalId = await pending.getAttribute('data-proposal')
  await pending.getByRole('button', { name: '确认', exact: true }).click()
  await page.getByRole('button', { name: '允许一次' }).first().click({ timeout: 2 * MINUTE })
  await shot('flow-2b-approved')
  const applied = page.locator(`[data-proposal="${proposalId}"][data-status="applied"]`).first()
  await applied.waitFor({ timeout: 15 * MINUTE })
  await turnDone(15 * MINUTE)
  log(`ok 确认: proposal ${proposalId} applied through dsh approval`)
  await shot('flow-2c-applied')

  // 3. 计算: metric_compute / score_compute run on the engine; the answer cards render the real results.
  await say('分析 10 月上旬配送准时率得分低于 80 分的站点')
  const reply = page.locator('[data-dsa-card="dsa/render"]').first()
  await reply.waitFor({ timeout: 3 * MINUTE })
  await turnDone()
  const traceable = reply.locator('button[data-traceable]')
  assert.ok(await traceable.count() > 5, 'the reply has numbers that open a trace')
  assert.match(await reply.innerText(), /样例数据/, 'the reply says the data is sample data')
  await shot('flow-3a-answer')
  // The score_compute row sits in the folded tool group of the turn: open the group, then the fold after the sentence that
  // announces the scoring; the row opens itself (it is an assumption).
  await page.getByRole('button', { name: /^已完成，用时/ }).last().click()
  await page.getByText('指标算出来了').last().locator('xpath=following::button[contains(normalize-space(.), "已调用工具")][1]').click()
  const scoreRow = page.getByRole('button', { name: /计分.*样例数据/ }).last()
  await scoreRow.waitFor({ timeout: 10_000 })
  await page.getByText('原文测试用例').last().waitFor({ timeout: 10_000 })
  await page.getByText('原文测试用例').last().scrollIntoViewIfNeeded()
  const facts = await page.locator('dl').filter({ hasText: '原文测试用例' }).last().innerText()
  assert.match(await scoreRow.innerText(), /样例数据/, 'the score_compute row badge says 样例数据')
  assert.match(facts, /通过 \d+\/\d+/, 'the score_compute card shows the 通过 7/7 badge for original-text cases')
  log('ok 计算: score_compute card and answer card on the engine run')
  await shot('flow-3b-score-card')

  // 4. 查看计算过程: a number opens its trace from the Host; a reload shows it again.
  await traceable.first().click()
  await page.getByText('计算步骤').first().waitFor({ timeout: 20_000 })
  const title = await page.locator('article[aria-label]').last().getAttribute('aria-label')
  await shot('flow-4a-trace')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByText('计算步骤').first().waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('article[aria-label]').last().getAttribute('aria-label'), title, 'the same trace after a reload')
  log(`ok 查看计算过程: trace "${title}" survives a reload`)
  await shot('flow-4b-trace-after-reload')

  // 5. 导出: the export card consumes the real compute results.
  await say('导出 Excel 给业务方')
  const exported = page.locator('[data-dsa-card="dsa/export"]').first()
  await exported.waitFor({ timeout: 2 * MINUTE })
  await turnDone()
  await page.getByTestId('dsa-export-source').first().waitFor({ timeout: 10_000 })
  log('ok 导出: export card with the run it was made from')
  await shot('flow-5-export')
} catch (error) {
  failure = error
  await page.screenshot({ path: join(out, 'flow-failure.png') }).catch(() => {})
} finally {
  await browser.close()
  if (!keep) {
    // The demo proposal rewrote data/library and left proposal, review and run files: put everything back.
    execFileSync('git', ['checkout', '--', 'data/library'], { cwd: REPO })
    execFileSync('git', ['clean', '-fdq', 'data/library'], { cwd: REPO })
    rmSync(join(REPO, 'data/runs'), { recursive: true, force: true })
    log('restored data/library to HEAD and removed demo proposal, review and run files')
  }
}
if (problems.length) log(`browser problems:\n${problems.slice(0, 10).join('\n')}`)
if (failure) { console.error(failure); process.exit(1) }
log('e2e flow passed')
