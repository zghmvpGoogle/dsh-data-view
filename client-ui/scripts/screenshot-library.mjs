// Screenshot the 指标库 page: every view for the chosen scheme versions, optionally at phone width and in dark mode.
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/screenshot-library.mjs <outDir> [url] [--width=390] [--dark] [--cities=广州,深圳] [--audit]
// Needs `dsh web` running with the dsa bundle (default http://127.0.0.1:3080) and `playwright` resolvable
// from the working directory (run it from the dsh checkout, or set NODE_PATH).
// --audit also prints WCAG AA text-contrast failures and horizontal overflow for every view, and exits 1 when there are any.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { contrast, overflow } from './audit.mjs'

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true] }))
const [outArg, urlArg] = process.argv.slice(2).filter(a => !a.startsWith('--'))
const out = resolve(outArg ?? 'library-screenshots')
const url = urlArg ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080'
const VIEWS = ['总览', '考核结果', '考核项', '审核队列', '度量与映射', '规则', '变更', '模板与用例']
const CITIES = String(flags.cities ?? '广州,深圳').split(',')
const WIDTH = Number(flags.width ?? 1500)
const DARK = flags.dark === true
const tag = `${WIDTH}${DARK ? '-dark' : ''}`

const require = createRequire(join(process.cwd(), 'noop.js'))
const { chromium } = require('playwright')

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ locale: 'zh-CN', colorScheme: DARK ? 'dark' : 'light', viewport: { width: WIDTH, height: 1000 } })
page.on('pageerror', error => { console.error('pageerror:', error.message) })
page.on('console', message => { if (message.type() === 'error') console.error('console:', message.text()) })

// Not networkidle: once sessions exist the web app keeps a connection busy, and the wait times out at random.
await page.goto(url, { waitUntil: 'domcontentloaded' })
await page.getByRole('button', { name: '指标库' }).first().waitFor({ timeout: 30000 })
// Open the library from the left sidebar (an icon rail on a narrow window).
await page.getByRole('button', { name: '指标库' }).first().click()
await page.getByRole('heading', { name: '指标库', level: 1 }).waitFor({ timeout: 15000 })
await page.getByRole('button', { name: /^选择方案/ }).waitFor({ timeout: 15000 })

/** Resize the viewport to the page's full content height, then shoot. */
async function shoot(file, navLabel = '指标库导航') {
  const height = await page.evaluate(label => {
    const nav = document.querySelector(`nav[aria-label="${label}"]`)
    let el = nav
    while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement
    return (el ?? document.body).scrollHeight
  }, navLabel)
  await page.setViewportSize({ width: WIDTH, height: Math.min(Math.max(height + 40, 800), 5000) })
  await page.waitForTimeout(250)
  await page.screenshot({ path: file })
  await page.setViewportSize({ width: WIDTH, height: 1000 })
}

let bad = 0
const report = async (label, scope) => {
  if (!flags.audit) return
  const low = scope
    ? await contrast(page, scope)
    : await contrast(page, '[aria-label="指标库导航"]').then(async nav => [...nav, ...await contrast(page, 'main')])
  const wide = await overflow(page, scope ?? 'body')
  bad += low.length + wide.length
  for (const row of low) console.log(`contrast ${label}: ${row.ratio} < ${row.need} ×${row.count} ${row.selector} "${row.sample}" ${row.color} on ${row.background} (${row.size}px)`)
  for (const row of wide) console.log(`overflow ${label}: ${row}`)
}

/** 度量与映射 is a button on 考核项, not a nav item. */
async function openLibraryView(view) {
  const nav = page.getByRole('navigation', { name: '指标库导航' })
  if (view === '度量与映射') {
    await nav.getByRole('button', { name: '考核项' }).click()
    const back = page.getByRole('button', { name: '返回考核项' })
    if (await back.isVisible().catch(() => false)) await back.click()
    await page.getByRole('button', { name: /度量与映射/ }).click()
    await page.getByRole('heading', { name: '度量与字段映射' }).waitFor({ timeout: 15000 })
    return
  }
  await nav.getByRole('button', { name: view }).click()
}

/** Open the first formula reference in the item detail and shoot the lineage popover. */
async function shootFormula(city) {
  const back = page.getByRole('button', { name: '返回考核项' })
  if (await back.isVisible().catch(() => false)) await back.click()
  const formula = page.getByRole('group', { name: '指标公式' })
  await formula.getByRole('button').first().waitFor({ timeout: 15000 })
  await formula.getByRole('button').first().click()
  await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 15000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(out, `${city}-考核项-公式溯源-${tag}.png`) })
  await report(`${city}/公式溯源`)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  console.log('saved', city, '公式溯源', tag)
}

for (const city of CITIES) {
  await page.getByRole('button', { name: /^选择方案/ }).click()
  await page.getByRole('option', { name: new RegExp(city) }).first().click()
  await page.getByText(`${city}合作商站点考核`).first().waitFor({ timeout: 15000 })
  for (const [n, view] of VIEWS.entries()) {
    const file = join(out, `${city}-${n + 1}-${view}-${tag}.png`)
    if (view === '考核结果') {
      // Results moved to 数据分析. Shoot that page, then come back for the scheme views.
      await page.getByRole('button', { name: '数据分析' }).first().click()
      await page.getByRole('heading', { name: '数据分析', level: 1 }).waitFor({ timeout: 15000 })
      await page.getByRole('navigation', { name: '数据分析' }).getByRole('button', { name: '考核结果' }).waitFor({ timeout: 15000 })
      await page.getByRole('navigation', { name: '数据分析' }).getByRole('button', { name: '考核结果' }).click()
      await page.waitForTimeout(500)
      await shoot(file, '数据分析')
      await report(`${city}/${view}`, '[data-page="analysis"]')
      await page.getByRole('button', { name: '指标库' }).first().click()
      await page.getByRole('navigation', { name: '指标库导航' }).waitFor({ timeout: 15000 })
      console.log('saved', city, view, tag, '(数据分析)')
      continue
    }
    await openLibraryView(view)
    await page.waitForTimeout(500)
    await shoot(file)
    await report(`${city}/${view}`)
    console.log('saved', city, view, tag)
    if (view === '考核项') await shootFormula(city)
  }
}

// The version switcher open.
await page.getByRole('button', { name: /^选择方案/ }).click()
await page.getByRole('combobox', { name: '搜索方案' }).waitFor()
await page.screenshot({ path: join(out, `version-picker-${tag}.png`) })
await report('version-picker')
await page.keyboard.press('Escape')
if (bad) { console.error(`${bad} audit finding(s)`); process.exitCode = 1 }
await browser.close()
