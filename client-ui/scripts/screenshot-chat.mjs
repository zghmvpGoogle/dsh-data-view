// Screenshot the conversation cards: one new session per prompt, the finished turn shot top to bottom, and the
// page text of the conversation saved beside the shots (<name>-<width>.txt) for reviewing the reply.
//   PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node client-ui/scripts/screenshot-chat.mjs <outDir> [url] [--width=1440] [--height=1100] [--dark] [--only=analysis,import] [--no-expand] [--turn-minutes=10]
// --no-expand shoots the turn as the user first sees it (tool groups left as they are); a tall --height fits a turn in one shot.
// Needs `scripts/dsh/run.sh` running (real DeepSeek model, CLAUDE.md), and `playwright` resolvable from the working directory
// (run it from the dsh checkout). Nothing is approved here, so a flow that asks for approval stops at the prompt.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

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
const only = typeof flags.only === 'string' ? new Set(flags.only.split(',')) : null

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

await page.goto(url, { waitUntil: 'domcontentloaded' })
await page.getByRole('button', { name: '新建会话' }).first().waitFor({ timeout: 30000 })
for (const [name, prompt] of FLOWS) {
  if (only && !only.has(name)) continue
  await page.getByRole('button', { name: '新建会话' }).first().click()
  await page.waitForTimeout(800)
  await say(prompt)
  // The turn has ended when the stop button has come and gone and no 深度求索中 indicator is left.
  await page.getByRole('button', { name: '停止生成' }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {})
  const ended = await page.getByRole('button', { name: '发送消息' }).waitFor({ state: 'visible', timeout: TURN_MS }).then(() => true, () => false)
  await page.getByText(/深度求索中/).first().waitFor({ state: 'hidden', timeout: 60_000 }).catch(() => {})
  await page.waitForTimeout(1500)
  if (!ended) problems.push(`${name}: the turn had not ended after ${TURN_MS / 60_000} minutes (waiting for approval?)`)
  if (EXPAND) await expandTools()
  await shootTurn(name)
  const text = await page.locator('main').first().innerText().catch(() => page.locator('body').innerText())
  writeFileSync(join(out, `${name}-${suffix}.txt`), text)
}
if (problems.length) process.stdout.write(`${problems.join('\n')}\n`)
await browser.close()
