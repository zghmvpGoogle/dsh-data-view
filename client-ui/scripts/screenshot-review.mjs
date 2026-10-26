// Walk 审核队列 in a running `dsh web`: the pending group, the folded 已确认 / 自动通过 groups, one pending decision
// confirmed with the 确认 button, the 总览 gate before and after. Screenshots go to <outDir>.
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/screenshot-review.mjs <outDir> [url] [--width=390] [--dark] [--audit] [--period=2026-10]
// Confirming writes data/library/decisions/<period>.confirmations.json; the script puts that file back as it found it
// (deletes it when it did not exist) so a walk leaves no confirmation behind. Needs `playwright` resolvable from the
// working directory (run it from the dsh checkout).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { contrast, overflow } from './audit.mjs'

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true] }))
const [outArg, urlArg] = process.argv.slice(2).filter(a => !a.startsWith('--'))
const out = resolve(outArg ?? 'review-screenshots')
const url = urlArg ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080'
const WIDTH = Number(flags.width ?? 1500)
const DARK = flags.dark === true
const PERIOD = String(flags.period ?? '2026-10')
const tag = `${WIDTH}${DARK ? '-dark' : ''}`
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const confirmations = join(process.env.DSA_LIBRARY_ROOT ?? join(REPO, 'data/library'), `decisions/${PERIOD}.confirmations.json`)
const before = existsSync(confirmations) ? readFileSync(confirmations) : null

const require = createRequire(join(process.cwd(), 'noop.js'))
const { chromium } = require('playwright')

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ locale: 'zh-CN', colorScheme: DARK ? 'dark' : 'light', viewport: { width: WIDTH, height: 1000 } })
const problems = []
page.on('pageerror', error => { problems.push(`pageerror: ${error.message}`) })
page.on('console', message => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })

async function shoot(name) {
  const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, 1000))
  await page.setViewportSize({ width: WIDTH, height: Math.min(height, 6000) })
  await page.screenshot({ path: join(out, `${name}-${tag}.png`), fullPage: true })
  await page.setViewportSize({ width: WIDTH, height: 1000 })
  if (flags.audit) {
    const low = (await contrast(page, 'main')).filter(row => !/工作区/.test(row.sample)).map(row => `contrast ${row.ratio} < ${row.need} ×${row.count} ${row.selector} "${row.sample}"`)
    const issues = [...low, ...await overflow(page)]
    if (issues.length) problems.push(`${name}: ${issues.join('；')}`)
  }
}

const nav = name => page.getByRole('navigation', { name: '指标库导航' }).getByRole('button', { name: new RegExp(`^${name}`) })
const gateText = async () => (await page.getByText(/^已完成 \d+ \/ \d+/).first().innerText().catch(() => ''))
let result
try {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '指标库' }).first().click({ timeout: 30000 })
  await nav('总览').waitFor({ timeout: 30000 })
  await nav('总览').click()
  await page.waitForTimeout(1500)
  const gateBefore = await gateText()
  await nav('审核队列').click()
  await page.getByRole('heading', { name: '待审', level: 2 }).waitFor({ timeout: 15000 })
  await page.waitForTimeout(800)
  const head = await page.getByRole('heading', { name: '待审', level: 2 }).locator('..').innerText()
  const folded = await page.locator('details summary').allInnerTexts()
  await shoot('01-pending')
  const button = page.getByRole('button', { name: '确认这条决策' })
  const hadButton = await button.isVisible().catch(() => false)
  const decisionTitle = hadButton ? await page.locator('[data-provisional]').first().innerText().then(t => t.split('\n').slice(0, 2).join(' ')) : ''
  if (hadButton) {
    await button.click()
    await page.getByText(/确认 · |确认。这条决策不再需要审核/).first().waitFor({ timeout: 15000 })
    await page.waitForTimeout(1200)
  }
  const headAfter = await page.getByRole('heading', { name: '待审', level: 2 }).locator('..').innerText()
  await shoot('02-confirmed')
  // an auto-passed decision, opened from its folded group
  const auto = page.locator('details').filter({ hasText: '自动通过' }).first()
  if (await auto.isVisible().catch(() => false)) {
    await auto.locator('summary').click()
    await auto.getByRole('button').first().click()
    await page.waitForTimeout(800)
    await shoot('03-auto')
  }
  const autoNote = await page.getByText(/默认通过，不需要逐条确认/).first().isVisible().catch(() => false)
  await nav('总览').click()
  await page.waitForTimeout(1500)
  const gateAfter = await gateText()
  await shoot('04-overview')
  result = { head, folded, hadButton, decisionTitle, headAfter, autoNote, gateBefore, gateAfter, problems }
} finally {
  await browser.close()
  if (before) writeFileSync(confirmations, before)
  else rmSync(confirmations, { force: true })
}
console.log(JSON.stringify({ ...result, restored: before ? 'kept the earlier file' : !existsSync(confirmations) }, null, 2))
