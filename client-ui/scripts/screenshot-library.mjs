// Screenshot the 指标库 page: every view for every scheme version.
// Usage: PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/screenshot-library.mjs <outDir> [url]
// Needs `dsh web` running with the dsa bundle (default http://127.0.0.1:3080) and `playwright` resolvable
// from the working directory (run it from the dsh checkout, or set NODE_PATH).
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const out = resolve(process.argv[2] ?? 'library-screenshots')
const url = process.argv[3] ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080'
const VIEWS = ['总览', '考核项', '审核队列', '度量与映射', '规则', '变更', '模板与用例']
const CITIES = ['广州', '深圳']
const WIDTH = 1500

const require = createRequire(join(process.cwd(), 'noop.js'))
const { chromium } = require('playwright')

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: WIDTH, height: 1000 } })
page.on('pageerror', error => { console.error('pageerror:', error.message) })
page.on('console', message => { if (message.type() === 'error') console.error('console:', message.text()) })

await page.goto(url, { waitUntil: 'networkidle' })
// Open the library from the left sidebar.
await page.getByText('指标库', { exact: true }).first().click()
await page.getByRole('heading', { name: '指标库', level: 1 }).waitFor({ timeout: 15000 })
await page.getByRole('group', { name: '选择方案' }).waitFor({ timeout: 15000 })

/** Resize the viewport to the page's full content height, then shoot. */
async function shoot(file) {
  const height = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="指标库导航"]')
    let el = nav
    while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement
    return (el ?? document.body).scrollHeight
  })
  await page.setViewportSize({ width: WIDTH, height: Math.min(Math.max(height + 40, 800), 4000) })
  await page.waitForTimeout(250)
  await page.screenshot({ path: file })
  await page.setViewportSize({ width: WIDTH, height: 1000 })
}

for (const city of CITIES) {
  await page.getByRole('group', { name: '选择方案' }).getByRole('button', { name: city }).click()
  await page.getByText(`${city}合作商站点考核`).first().waitFor({ timeout: 15000 })
  for (const [n, view] of VIEWS.entries()) {
    await page.getByRole('navigation', { name: '指标库导航' }).getByRole('button', { name: view }).click()
    await page.waitForTimeout(400)
    await shoot(join(out, `${city}-${n + 1}-${view}.png`))
    console.log('saved', city, view)
  }
}
await browser.close()
