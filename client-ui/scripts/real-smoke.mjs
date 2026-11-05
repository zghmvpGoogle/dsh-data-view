// Real-data smoke run (docs/foundation-plan.md F5.1): 总览, 考核结果, 站点详情 (open one number's 计算过程), 看板,
// 数据源, then a few real conversation questions. Checks: no pageerror, no English error text in the body, table
// numbers written per ui-guidelines 4.11, the 计算过程 opens, 数据取于 HH:MM shows on fetched results, and the
// 结果不完整 notice shows exactly when expected. Judgments live in real-smoke-lib.mjs (tested).
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/real-smoke.mjs [url] [--out=<dir>] [--city=广州]
//     [--partial=yes|no|skip] [--no-fetched] [--questions=<file>|--no-chat] [--width=1440]
// Needs `scripts/dsh/run.sh` running against the real main database and the real DeepSeek relay (CLAUDE.md). Page text,
// shots and the verdict go to --out (default $DSH_HOME/dsa/acceptance/<date>/), never into the repository; only the
// verdict line (通过 / 不通过 and rule names) is meant to be copied into docs/foundation-plan.md §9.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tableCells, verdict } from './real-smoke-lib.mjs'

const argv = process.argv.slice(2)
const flags = Object.fromEntries(argv.filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true] }))
const [urlArg] = argv.filter(a => !a.startsWith('--'))
const url = urlArg ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080'
const today = new Date().toISOString().slice(0, 10)
const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const out = resolve(String(flags.out ?? join(home, 'dsa', 'acceptance', today)))
const CITY = String(flags.city ?? '广州')
const WIDTH = Number(flags.width ?? 1440)
const PARTIAL = flags.partial === 'yes' ? true : flags.partial === 'no' ? false : undefined
const FETCHED = !flags['no-fetched']
const HERE = dirname(fileURLToPath(import.meta.url))
/** Typical questions of an analyst; the run asks them on whatever month the real database holds. */
const QUESTIONS = [
  { id: 'smoke-worst', question: '本月考核结果里哪些站点是极差？主要扣在哪些考核项？' },
  { id: 'smoke-distribution', question: '配送准时率在各排名区域的得分分布' },
  { id: 'smoke-diagnose', question: '总分最低的站点为什么丢分？失分最多的几项是什么' },
  { id: 'smoke-health', question: '给本月的数据做一次体检' },
]

mkdirSync(out, { recursive: true })
const require = createRequire(join(process.cwd(), 'noop.js'))
const { chromium } = require('playwright')
const browser = await chromium.launch()
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: WIDTH, height: 1000 } })
let pageErrors = []
page.on('pageerror', error => { pageErrors.push(error.message) })

const stages = []
/** Collect one stage: body text of the main area, table cells, and the page errors since the last stage. */
async function collect(name, extra = {}) {
  await page.waitForTimeout(600)
  const { text, cells } = await page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body
    return { text: main.innerText, cells: [...main.querySelectorAll('td')].map(td => td.innerText.trim()) }
  })
  writeFileSync(join(out, `${name}.txt`), text)
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true })
  stages.push({ name, text, cells, pageErrors, ...extra })
  pageErrors = []
}

async function step(name, work) {
  try { await work() } catch (error) { stages.push({ name, text: '', cells: [], pageErrors: [`步骤没有走完：${error.message.split('\n')[0]}`] }) }
}

await page.goto(url, { waitUntil: 'domcontentloaded' })
await page.getByRole('button', { name: '指标库' }).first().waitFor({ timeout: 30000 })

await step('总览', async () => {
  await page.getByRole('button', { name: '指标库' }).first().click()
  await page.getByRole('heading', { name: '指标库', level: 1 }).waitFor({ timeout: 15000 })
  await page.getByRole('button', { name: /^选择方案/ }).click()
  await page.getByRole('option', { name: new RegExp(CITY) }).first().click()
  await collect('总览')
})

await step('考核结果', async () => {
  await page.getByRole('button', { name: '数据分析' }).first().click()
  await page.getByRole('heading', { name: '数据分析', level: 1 }).waitFor({ timeout: 15000 })
  await page.getByRole('navigation', { name: '数据分析' }).getByRole('button', { name: '考核结果' }).click()
  await page.locator('[id^="results-row-"], [id^="results-card-"]').first().waitFor({ timeout: 180000 })
  await collect('考核结果', { expect: { fetched: FETCHED, partial: PARTIAL } })
})

await step('站点详情', async () => {
  await page.locator('[id^="results-row-"]').first().click()
  await page.getByRole('button', { name: '关闭站点详情' }).waitFor({ timeout: 15000 })
  const number = page.locator('aside [data-traceable]').first()
  let traceOpened = false
  if (await number.count()) {
    await number.click()
    // opened and on top: the panel holds the point at its own centre (not covered by the station overlay)
    traceOpened = await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="计算过程"]')].some(el => {
      const box = el.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) return false
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + Math.min(box.height / 2, 200))
      return top !== null && el.contains(top)
    }), null, { timeout: 15000 }).then(() => true, () => false)
  }
  await collect('站点详情', { traceOpened, expect: { trace: true } })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
})

await step('看板', async () => {
  await page.getByRole('navigation', { name: '数据分析' }).getByRole('button', { name: '看板' }).click()
  await collect('看板')
})

await step('数据源', async () => {
  await page.getByRole('button', { name: '数据源' }).first().click()
  await page.getByRole('heading', { name: '数据源', level: 1 }).waitFor({ timeout: 15000 })
  await collect('数据源')
})
await browser.close()

if (!flags['no-chat']) {
  const file = flags.questions ? resolve(String(flags.questions)) : join(out, 'questions.json')
  if (!flags.questions) writeFileSync(file, JSON.stringify(QUESTIONS, null, 2))
  const chatDir = join(out, 'chat')
  const run = spawnSync(process.execPath, [join(HERE, 'screenshot-chat.mjs'), chatDir, url, `--questions=${file}`, '--repeat=1', `--width=${WIDTH}`, '--no-expand', ...(existsSync(join(chatDir, 'runs.json')) ? ['--resume'] : [])], { stdio: 'inherit' })
  if (run.status !== 0) stages.push({ name: '对话', text: '', cells: [], pageErrors: ['对话批次没有正常结束'] })
  for (const name of existsSync(chatDir) ? readdirSync(chatDir).filter(f => f.endsWith('.txt')).sort() : []) {
    const text = readFileSync(join(chatDir, name), 'utf8')
    stages.push({ name: `对话/${name.replace(/\.txt$/, '')}`, text, cells: tableCells(text), pageErrors: [] })
  }
}

const result = verdict(stages)
writeFileSync(join(out, 'verdict.json'), JSON.stringify({ at: new Date().toISOString(), url: url.replace(/token=[^&]+/, 'token=…'), ...result }, null, 2))
process.stdout.write(`${result.passed ? '通过' : '不通过'}${result.reasons.length ? `：${result.reasons.join('；')}` : ''}\n结果在 ${out}\n`)
process.exitCode = result.passed ? 0 : 1
