// Walk the 数据源 page against a running `dsh web`: add a PostgreSQL connection, test it, save it, browse its tables,
// make it primary, edit it with a blank password, add and remove a second one. Screenshots go to <outDir>.
//   DSA_PG='{"host":"127.0.0.1","port":5433,"database":"…","user":"…","password":"…","schema":"public"}' \
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/screenshot-datasources.mjs <outDir> [url] [--width=390] [--dark] [--audit]
// The password is typed into the form only; it is never printed. Needs `playwright` resolvable from the working directory.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { contrast, overflow } from './audit.mjs'

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true] }))
const [outArg, urlArg] = process.argv.slice(2).filter(a => !a.startsWith('--'))
const out = resolve(outArg ?? 'datasource-screenshots')
const url = urlArg ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080'
const WIDTH = Number(flags.width ?? 1500)
const DARK = flags.dark === true
const tag = `${WIDTH}${DARK ? '-dark' : ''}`
const pg = JSON.parse(process.env.DSA_PG ?? 'null')
if (!pg) throw new Error('DSA_PG 未设置')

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
    const low = (await contrast(page, '[class*="_pageContent"]')).map(row => `contrast ${row.ratio} < ${row.need} ×${row.count} ${row.selector} "${row.sample}" ${row.color} on ${row.background}`)
    const issues = [...low, ...await overflow(page)]
    if (issues.length) problems.push(`${name}: ${issues.join('；')}`)
  }
}

async function fill(label, value) {
  const box = page.getByLabel(label, { exact: true })
  await box.fill('')
  await box.fill(String(value))
}

const main = page.getByRole('main').last()
await page.goto(url, { waitUntil: 'domcontentloaded' })
await page.getByRole('button', { name: '数据源' }).first().waitFor({ timeout: 30000 })
await page.getByRole('button', { name: '数据源' }).first().click()
await page.getByRole('heading', { name: '数据源', level: 1 }).waitFor({ timeout: 15000 })
await page.waitForTimeout(800)
await shoot('01-list')

// add the PostgreSQL connection, test it, save it
await page.getByRole('button', { name: '新增 PostgreSQL 数据源' }).first().click()
await fill('名称', pg.label ?? '合成 PG 库')
await fill('主机', pg.host)
await fill('端口', pg.port)
await fill('数据库名', pg.database)
await fill('用户名', pg.user)
await fill('密码', pg.password)
await fill('Schema', pg.schema ?? 'public')
if (pg.mappings) await page.getByLabel('映射文件', { exact: true }).selectOption(pg.mappings)
const form = page.locator('form').first()
await form.getByRole('button', { name: '测试连接' }).click()
await form.getByText(/连接成功|连接失败/).first().waitFor({ timeout: 20000 })
const addTest = await form.getByText(/连接成功|连接失败/).first().innerText()
await shoot('02-form-tested')
await page.getByRole('button', { name: '保存', exact: true }).click()
await page.locator('form').waitFor({ state: 'detached', timeout: 15000 }).catch(async () => {
  throw new Error(`保存失败：${await page.locator('form').first().innerText()}`.slice(0, 400))
})
await page.waitForTimeout(800)
await shoot('03-saved')

// browse tables of the new connection
const card = page.locator('article, li, section').filter({ hasText: pg.label ?? '合成 PG 库' }).filter({ has: page.getByRole('button', { name: '编辑' }) }).first()
await card.getByRole('button', { name: '浏览表' }).click()
await page.getByText(/report_灯塔_订单_站点/).first().waitFor({ timeout: 20000 })
await shoot('04-tables')

// make it primary when it is not
const setPrimary = card.getByRole('button', { name: '设为主数据库' })
if (await setPrimary.isEnabled().catch(() => false)) {
  await setPrimary.click()
  const confirm = page.getByRole('button', { name: '确认切换' })
  if (await confirm.isVisible().catch(() => false)) await confirm.click()
  await page.waitForTimeout(1200)
}
await shoot('05-primary')

// edit with a blank password: the saved one stays
await card.getByRole('button', { name: '编辑' }).click()
const password = page.getByLabel('密码', { exact: true })
const placeholder = await password.getAttribute('placeholder')
const typed = await password.inputValue()
await shoot('06-edit')
const editForm = page.locator('form').first()
await editForm.getByRole('button', { name: '测试连接' }).click()
await editForm.getByText(/连接成功|连接失败/).first().waitFor({ timeout: 20000 })
const editTest = await editForm.getByText(/连接成功|连接失败/).first().innerText()
await editForm.getByRole('button', { name: '取消' }).click()

// a second connection, then remove it
await page.getByRole('button', { name: '新增 PostgreSQL 数据源' }).first().click()
await fill('名称', '临时库')
await fill('主机', pg.host)
await fill('端口', pg.port)
await fill('数据库名', pg.database)
await fill('用户名', pg.user)
await page.getByRole('button', { name: '保存', exact: true }).click()
await page.getByText('临时库').first().waitFor({ timeout: 15000 })
await page.waitForTimeout(600)
await shoot('07-two')
const second = page.locator('article, li, section').filter({ hasText: '临时库' }).filter({ has: page.getByRole('button', { name: '删除' }) }).first()
await second.getByRole('button', { name: '删除' }).click()
const confirmRemove = page.getByRole('button', { name: '确认删除' })
if (await confirmRemove.isVisible().catch(() => false)) await confirmRemove.click()
await page.waitForTimeout(1200)
const gone = !(await page.getByText('临时库').first().isVisible().catch(() => false))
await shoot('08-removed')

const body = await main.innerText().catch(() => '')

// restore: the startup source becomes primary again and the PostgreSQL connection is removed, so the walk can run again
let restored = false
const envCard = page.locator('article, li, section').filter({ hasText: '启动参数' }).filter({ has: page.getByRole('button', { name: '设为主数据库' }) }).first()
if (await envCard.isVisible().catch(() => false)) {
  await envCard.getByRole('button', { name: '设为主数据库' }).click()
  const confirm = page.getByRole('button', { name: '确认切换' })
  if (await confirm.isVisible().catch(() => false)) await confirm.click()
  await page.waitForTimeout(1200)
  await shoot('09-env-primary')
  await card.getByRole('button', { name: '删除' }).click()
  const confirmPg = page.getByRole('button', { name: '确认删除' })
  if (await confirmPg.isVisible().catch(() => false)) await confirmPg.click()
  await page.waitForTimeout(1200)
  restored = !(await page.getByText(pg.label ?? '合成 PG 库').first().isVisible().catch(() => false))
}
console.log(JSON.stringify({
  addTest, editPasswordEmpty: typed === '', editPlaceholder: placeholder, editTest, secondRemoved: gone,
  passwordOnPage: body.includes(pg.password), restored, problems,
}, null, 2))
await browser.close()
