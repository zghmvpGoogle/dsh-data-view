// Walk 度量与映射 in a running `dsh web`: the station mapping, the mapping editor of one measure, then the trial result.
// Does not click 保存 — a real host would write the mapping file. Saving is checked separately.
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/screenshot-mapping.mjs <outDir> [url] [--width=390] [--dark] [--audit]
// Needs `playwright` resolvable from the working directory (run it from the dsh checkout).
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { contrast, overflow } from './audit.mjs'

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true] }))
const [outArg, urlArg] = process.argv.slice(2).filter(a => !a.startsWith('--'))
const out = resolve(outArg ?? 'mapping-screenshots')
const url = urlArg ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080'
const WIDTH = Number(flags.width ?? 1500)
const DARK = flags.dark === true
const tag = `${WIDTH}${DARK ? '-dark' : ''}`

const require = createRequire(join(process.cwd(), 'noop.js'))
const { chromium } = require('playwright')

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ locale: 'zh-CN', colorScheme: DARK ? 'dark' : 'light', viewport: { width: WIDTH, height: 1000 } })
const problems = []
page.on('pageerror', error => { problems.push(`pageerror: ${error.message}`) })
page.on('console', message => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })

async function shoot(name, locator) {
  await locator.scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await locator.screenshot({ path: join(out, `${name}-${tag}.png`) })
  if (flags.audit) {
    const low = (await contrast(page, 'main')).filter(row => !/工作区/.test(row.sample)).map(row => `contrast ${row.ratio} < ${row.need} ×${row.count} ${row.selector} "${row.sample}"`)
    const issues = [...low, ...await overflow(page)]
    if (issues.length) problems.push(`${name}: ${issues.join('；')}`)
  }
}

const editor = () => page.getByRole('region', { name: '字段映射' }).first()

let result
try {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '指标库' }).first().click({ timeout: 30000 })
  await page.getByRole('navigation', { name: '指标库导航' }).getByRole('button', { name: '考核项' }).click({ timeout: 30000 })
  const back = page.getByRole('button', { name: '返回考核项' })
  if (await back.isVisible().catch(() => false)) await back.click()
  await page.getByRole('button', { name: /度量与映射/ }).click()
  await page.getByRole('heading', { name: '度量与字段映射' }).waitFor({ timeout: 15000 })
  await page.waitForTimeout(800)
  const station = page.getByRole('region', { name: '站点映射' }).first()
  if (await station.isVisible().catch(() => false)) await shoot('00-station', station)
  const tableRow = page.locator('tr[id^="measure-row-"]')
  if (await tableRow.first().isVisible().catch(() => false)) {
    const mapped = tableRow.filter({ hasNotText: '未映射' })
    const target = await mapped.first().isVisible().catch(() => false) ? mapped.first() : tableRow.first()
    await target.click()
  } else {
    const cards = page.getByRole('list', { name: '度量与字段映射' }).getByRole('button')
    const mapped = cards.filter({ hasNotText: '未映射' })
    const target = await mapped.first().isVisible().catch(() => false) ? mapped.first() : cards.first()
    await target.click()
  }
  await editor().waitFor({ timeout: 15000 })
  await page.getByText('正在读取表…').waitFor({ state: 'hidden', timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(400)
  await shoot('01-editor', editor())
  // Do not click 保存: a real host writes the mapping file.
  await editor().getByRole('button', { name: '试算' }).click()
  await Promise.race([
    page.getByRole('status', { name: '试算结果' }).waitFor({ timeout: 60000 }),
    editor().getByRole('alert').waitFor({ timeout: 60000 }),
  ])
  await page.waitForTimeout(400)
  await shoot('02-trial', editor())
  const trialText = await page.getByRole('status', { name: '试算结果' }).innerText().catch(() => '')
  const alertText = await editor().getByRole('alert').innerText().catch(() => '')
  result = { trialText, alertText, problems }
} finally {
  await browser.close()
}
console.log(JSON.stringify(result ?? { problems }, null, 2))
if (problems.length) process.exitCode = 1
