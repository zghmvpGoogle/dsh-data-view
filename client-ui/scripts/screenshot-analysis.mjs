// Screenshot the 数据分析 page: 考核结果, one station detail, 对账与回测, 版本影响.
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/screenshot-analysis.mjs <outDir> [url] [--width=390] [--dark] [--cities=广州,深圳] [--audit]
// Needs `dsh web` running with the dsa bundle (default http://127.0.0.1:3080) and `playwright` resolvable
// from the working directory (run it from the dsh checkout, or set NODE_PATH).
// --audit prints WCAG AA text-contrast failures and horizontal overflow inside the page content, and exits 1 when there are any.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { contrast, overflow } from './audit.mjs'

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true] }))
const [outArg, urlArg] = process.argv.slice(2).filter(a => !a.startsWith('--'))
const out = resolve(outArg ?? 'analysis-screenshots')
const url = urlArg ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080'
const CITIES = String(flags.cities ?? '广州,深圳').split(',')
const WIDTH = Number(flags.width ?? 1500)
const DARK = flags.dark === true
const tag = `${WIDTH}${DARK ? '-dark' : ''}`
const SCOPE = '[data-page="analysis"]'

const require = createRequire(join(process.cwd(), 'noop.js'))
const { chromium } = require('playwright')

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ locale: 'zh-CN', colorScheme: DARK ? 'dark' : 'light', viewport: { width: WIDTH, height: 1000 } })
page.on('pageerror', error => { console.error('pageerror:', error.message) })
page.on('console', message => { if (message.type() === 'error') console.error('console:', message.text()) })

await page.goto(url, { waitUntil: 'domcontentloaded' })
await page.getByRole('button', { name: '数据分析' }).first().waitFor({ timeout: 30000 })
await page.getByRole('button', { name: '数据分析' }).first().click()
await page.getByRole('heading', { name: '数据分析', level: 1 }).waitFor({ timeout: 15000 })
await page.getByRole('button', { name: /^选择方案/ }).waitFor({ timeout: 15000 })

/** Resize the viewport to the page content height, then shoot. */
async function shoot(file) {
  const height = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="数据分析"]')
    let el = nav
    while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement
    return (el ?? document.body).scrollHeight
  })
  await page.setViewportSize({ width: WIDTH, height: Math.min(Math.max(height + 40, 800), 5000) })
  await page.waitForTimeout(250)
  await page.screenshot({ path: file })
  await page.setViewportSize({ width: WIDTH, height: 1000 })
}

let bad = 0
async function report(label) {
  if (!flags.audit) return
  const low = await contrast(page, SCOPE)
  const wide = await overflow(page, SCOPE)
  bad += low.length + wide.length
  for (const row of low) console.log(`contrast ${label}: ${row.ratio} < ${row.need} ×${row.count} ${row.selector} "${row.sample}" ${row.color} on ${row.background} (${row.size}px)`)
  for (const row of wide) console.log(`overflow ${label}: ${row}`)
}

async function openTab(name) {
  await page.getByRole('navigation', { name: '数据分析' }).getByRole('button', { name }).click()
}

/** Click the first station that is actually on screen (the table row, or the narrow card). */
async function openStation() {
  await page.waitForFunction(() => {
    const visible = el => el instanceof HTMLElement && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0
    return [...document.querySelectorAll('[id^="results-row-"], [id^="results-card-"]')].some(visible)
  }, null, { timeout: 30000 })
  const card = page.locator('[id^="results-card-"]').first()
  const row = page.locator('[id^="results-row-"]').first()
  if (await card.isVisible()) await card.click()
  else await row.click()
  await page.getByRole('button', { name: '关闭站点详情' }).waitFor({ timeout: 15000 })
  await page.waitForTimeout(400)
}

for (const city of CITIES) {
  await page.getByRole('button', { name: /^选择方案/ }).click()
  await page.getByRole('option', { name: new RegExp(city) }).first().click()
  await page.getByRole('button', { name: new RegExp(`选择方案，当前 ${city}`) }).waitFor({ timeout: 15000 })

  await openTab('考核结果')
  await page.waitForTimeout(500)
  await shoot(join(out, `${city}-1-考核结果-${tag}.png`))
  await report(`${city}/考核结果`)
  console.log('saved', city, '考核结果', tag)

  await openStation()
  await shoot(join(out, `${city}-2-站点详情-${tag}.png`))
  await report(`${city}/站点详情`)
  console.log('saved', city, '站点详情', tag)
  await page.getByRole('button', { name: '关闭站点详情' }).click()

  await openTab('对账与回测')
  await page.getByRole('region', { name: '对账与回测' }).or(page.getByText('还没有对账记录')).first().waitFor({ timeout: 15000 })
  await page.waitForTimeout(400)
  await shoot(join(out, `${city}-3-对账与回测-${tag}.png`))
  await report(`${city}/对账与回测`)
  console.log('saved', city, '对账与回测', tag)

  await openTab('版本影响')
  await page.getByText(/总分变化|没有第二个版本|更早月份的方案版本|同一个版本|请选择要看|对比失败|正在用两个版本/).first().waitFor({ timeout: 30000 })
  await page.getByText('正在用两个版本各算一遍…').waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {})
  await page.waitForTimeout(400)
  await shoot(join(out, `${city}-4-版本影响-${tag}.png`))
  await report(`${city}/版本影响`)
  console.log('saved', city, '版本影响', tag)
}

if (bad) { console.error(`${bad} audit finding(s)`); process.exitCode = 1 }
await browser.close()
