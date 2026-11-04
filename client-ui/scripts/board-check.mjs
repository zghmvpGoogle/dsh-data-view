// Acceptance for the 结果 tab and 看板 (docs/board-redesign-plan.md §11, B6.1).
//   node client-ui/scripts/board-check.mjs <outDir> <url> [--only=worst,...] [--turn-minutes=20] [--shots-only] [--questions=<file>]
// --questions: a JSON array of { id, question } in place of QUESTIONS (questions about real stations stay out of the repo).
// Four new sessions (worst, grades, diagnose, reconcile). Each one: autoOpen, matchesCard, survivesReload,
// rerunSame, saveToBoard. After all of them: noCrossTalk, oldNoPopup. Writes <outDir>/board-check.json.
// When the result on screen cannot be recomputed, rerunSame and saveToBoard walk 本对话的结果 from the last
// option backward, then switch back to the last result so noCrossTalk still uses the check 2 signature.
// Screenshots: <id>-1440.png after the turn, <id>-board-1440.png on the board page (1440 light).
// --shots-only asks nothing: it opens the sessions and boards named in an existing board-check.json
// (or the question text, when that file is missing) and adds 1440-dark, 390, 390-dark.
// A missing button or a timeout marks that check pass:false and the batch continues.
// When autoOpen fails (the turn left no 结果 tab), matchesCard, survivesReload, rerunSame,
// saveToBoard and noCrossTalk are pass:null with detail 前提不满足：autoOpen. null is listed in the
// json and the console, and it does not fail the total. A turn that times out still runs the later
// checks; that question is stored with turnEnded:false.
// Needs `scripts/dsh/run.sh` (real DeepSeek) and `playwright` resolvable from the working directory.
// Importing this file does not launch a browser.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** id, question. Wording is the B6.1 list. */
export const QUESTIONS = [
  { id: 'worst', question: '10 月上旬配送准时率最低的 5 个站点' },
  { id: 'grades', question: '广州 10 月的评级分布' },
  { id: 'diagnose', question: '番禺007站为什么丢分，失分最多的几项是什么' },
  { id: 'reconcile', question: '把本月结果和官方结算表对账，差异按原因分类' },
]

/** Per-question check names. The last two run once, after every question. */
export const CHECK_NAMES = ['autoOpen', 'matchesCard', 'survivesReload', 'rerunSame', 'saveToBoard', 'noCrossTalk', 'oldNoPopup']

const UNCHANGED = '数据没有变化。'
const OPEN_RIGHT = '在右侧查看'
const RESULT_ARTICLE = '结果'
const RESULT_LIST = 'select[aria-label="本对话的结果"]'
const NOT_RERUNNABLE_REASON = '模型写的结论，数字不能重算'
const RERUN_WAIT_MS = 120_000
const WIDGET_WAIT_MS = 120_000

/**
 * True when this file is the program node was asked to run.
 * @param entry - process.argv[1].
 * @param metaUrl - import.meta.url of this module.
 */
export function invokedDirectly(entry = process.argv[1], metaUrl = import.meta.url) {
  if (!entry) return false
  try {
    return pathToFileURL(realpathSync(entry)).href === pathToFileURL(realpathSync(fileURLToPath(metaUrl))).href
  } catch {
    return metaUrl === pathToFileURL(entry).href
  }
}

/** Collapse whitespace and drop the sort arrow a header button shows. */
export function normalizeText(text) {
  return String(text ?? '').replace(/[↕↑↓]/gu, '').replace(/\s+/gu, ' ').trim()
}

/**
 * Row count a table admits to. Prefer “共 N 行”, then a bare “N 行”, else the visible rows.
 * @param text - header or note next to the table.
 * @param visibleRows - tbody rows currently drawn.
 */
export function parseRowCount(text, visibleRows) {
  const source = String(text ?? '')
  const total = /共\s*(\d+)\s*行/u.exec(source)
  if (total) return Number(total[1])
  const labeled = /(?:^|[^\d])(\d+)\s*行/u.exec(source)
  if (labeled) return Number(labeled[1])
  return visibleRows
}

/**
 * Table signature: headers, the first three row texts, the row count, and every row for containment checks.
 * @param raw - headers, rows, and the nearby count text, as read from the DOM.
 */
export function signatureFromExtract(raw) {
  const headers = (raw?.headers ?? []).map(normalizeText).filter(Boolean)
  const allRows = (raw?.rows ?? []).map(normalizeText).filter(Boolean)
  return {
    headers,
    rows: allRows.slice(0, 3),
    allRows,
    rowCount: parseRowCount(raw?.countText ?? '', allRows.length),
  }
}

/** Header lists equal in order. */
export function sameHeaders(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((header, index) => header === b[index])
}

/** First-row lists equal in order. */
export function sameRows(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((row, index) => row === b[index])
}

/** Reload / cross-session identity: headers, first three rows, and the row count. */
export function sameSignature(a, b) {
  if (!a || !b) return false
  return sameHeaders(a.headers, b.headers) && sameRows(a.rows, b.rows) && a.rowCount === b.rowCount
}

/** Whether every needed header appears in `have`, in order (extra columns are allowed). */
export function headersFound(need, have) {
  if (!need?.length) return false
  let index = 0
  for (const header of have ?? []) {
    if (header === need[index]) index += 1
    if (index === need.length) return true
  }
  return false
}

/** A row hits when the texts are equal, or the shorter one (at least 8 characters) sits inside the longer one. */
function rowHits(need, got) {
  if (need === got) return true
  const short = need.length <= got.length ? need : got
  const long = short === need ? got : need
  return short.length >= 8 && long.includes(short)
}

/** Every needed row is somewhere in the card table. An empty list has nothing missing. */
export function rowsFound(need, have) {
  return (need ?? []).every(row => (have ?? []).some(got => rowHits(row, got)))
}

/** Titles match after the same whitespace cleanup. */
export function titlesEqual(a, b) {
  const left = normalizeText(a)
  return left !== '' && left === normalizeText(b)
}

/**
 * Badge words glued onto a card heading or step row (数据来源、临时口径、达标/未达标, and the
 * one-line state after a card title). A word that also appears in the right title is part of that
 * title, so it stays — 「临时口径」 is both a badge and the sql_query result title.
 */
const CARD_BADGES = ['合成数据', '样例数据', '数仓数据', '自定义数据', '临时口径', '待确认', '假设', '未达标', '达标']

/** Card title with badge words removed. `panelTitle` decides which badge words are really the title. */
export function stripCardBadges(cardTitle, panelTitle) {
  let text = normalizeText(cardTitle)
  const right = normalizeText(panelTitle)
  const badges = [...CARD_BADGES].sort((a, b) => b.length - a.length)
  for (const badge of badges) {
    if (right.includes(badge)) continue
    text = text.split(badge).join(' ')
  }
  return normalizeText(text
    .replace(/\d+\s*项检查全部通过/gu, ' ')
    .replace(/\d+\s*项未通过/gu, ' ')
    .replace(/\d+\s*项需注意/gu, ' ')
    .replace(/没有检查项/gu, ' ')
    .replace(/\d+\s*处不同/gu, ' '))
}

/**
 * Loose card title: after badges are removed, the right title's first “ · ” piece is contained in the
 * card title, or the card title is contained in the right title.
 */
export function cardTitlesMatch(panelTitle, cardTitle) {
  const right = normalizeText(panelTitle)
  const card = stripCardBadges(cardTitle, panelTitle)
  if (!right || !card) return false
  const first = right.split(' · ')[0]
  return Boolean(first) && (card.includes(first) || right.includes(card))
}

/** Heading texts, then the step-row line and its · / newline pieces. */
export function titleCandidatesFrom(headings, rowText) {
  const out = []
  for (const heading of headings ?? []) out.push(heading)
  if (rowText) {
    out.push(rowText)
    for (const part of String(rowText).split(/[·\n]/u)) out.push(part)
  }
  return out
}

/** The candidate equal to the panel title, or else the first non-empty candidate. */
export function pickCardTitle(panelTitle, candidates) {
  const wanted = normalizeText(panelTitle)
  for (const candidate of candidates ?? []) {
    if (wanted && normalizeText(candidate) === wanted) return wanted
  }
  for (const candidate of candidates ?? []) {
    const text = normalizeText(candidate)
    if (text) return text
  }
  return ''
}

/** Prefer a card whose title candidate equals the panel, then the last card that actually has a table. */
export function pickCard(panelTitle, cards) {
  if (!cards?.length) return null
  const wanted = normalizeText(panelTitle)
  const titled = cards.filter(card => (card.titleCandidates ?? []).some(candidate => wanted && normalizeText(candidate) === wanted))
  const pool = titled.length ? titled : cards
  const withTable = pool.filter(card => (card.tables ?? []).some(table => (table.headers ?? []).length > 0))
  const list = withTable.length ? withTable : pool
  return list[list.length - 1]
}

/**
 * matchesCard: the card is the one whose table contains the panel's first-table headers and first
 * three rows. Do not choose by title first (a 评级分布 result was compared with 数据体检卡, which
 * sits earlier in the turn). Two hits in one turn — the tool-step card and the reply card at the
 * end — resolve to the last hit, the one nearest the end of the turn. The title is then the loose
 * check in `cardTitlesMatch`. A table hit whose title misses is pass false and the detail names
 * both titles (and both header lists).
 */
function cardTableHits(signature, card) {
  return (card.tables ?? []).some(item => headersFound(signature.headers, item.headers) && rowsFound(signature.rows, item.allRows ?? item.rows))
}

function lastCard(cards) {
  const withTable = cards.filter(card => (card.tables ?? []).some(table => (table.headers ?? []).length > 0))
  const pool = withTable.length ? withTable : cards
  return pool[pool.length - 1] ?? null
}

export function matchCard(panelTitle, signature, cards) {
  if (!signature?.headers?.length) return { pass: false, detail: '右侧没有表' }
  const list = cards ?? []
  if (list.length === 0) return { pass: false, detail: `对话里没有「${OPEN_RIGHT}」` }
  const tableHits = list.filter(card => cardTableHits(signature, card))
  // Document order is turn order. The last table hit is the reply card when the tool step drew the same table.
  const card = tableHits[tableHits.length - 1] ?? lastCard(list)
  if (!card) return { pass: false, detail: `对话里没有「${OPEN_RIGHT}」` }
  const cardTitle = pickCardTitle(panelTitle, card.titleCandidates)
  if (tableHits.includes(card) && cardTitlesMatch(panelTitle, cardTitle)) {
    return { pass: true, detail: `标题「${normalizeText(panelTitle)}」；表头「${signature.headers.join(' / ')}」` }
  }
  const cardHeads = (card.tables ?? []).map(item => (item.headers ?? []).join(' / ')).filter(Boolean).join('；') || '无'
  return {
    pass: false,
    detail: `右侧标题「${normalizeText(panelTitle)}」，卡片标题「${cardTitle}」；右侧表头「${signature.headers.join(' / ')}」，卡片表头「${cardHeads}」`,
  }
}

/** saveToBoard: the widget's first table has the same headers and the same row count as check 2. */
export function matchWidget(signature, widget) {
  if (!signature) return { pass: false, detail: '第 2 项没有记下表签名' }
  if (!widget?.headers?.length) return { pass: false, detail: '看板上没有表' }
  const headersOk = sameHeaders(signature.headers, widget.headers)
  const countOk = signature.rowCount === widget.rowCount
  if (headersOk && countOk) return { pass: true, detail: `表头「${signature.headers.join(' / ')}」，${signature.rowCount} 行` }
  return {
    pass: false,
    detail: `右侧表头「${signature.headers.join(' / ')}」${signature.rowCount} 行，看板表头「${widget.headers.join(' / ')}」${widget.rowCount} 行`,
  }
}

/** survivesReload / noCrossTalk: title and table signature equal what check 2 recorded. */
export function matchReload(expected, got) {
  if (!expected) return { pass: false, detail: '第 2 项没有记下表签名' }
  if (!got) return { pass: false, detail: '结果标签不在' }
  const titleOk = titlesEqual(expected.title, got.title)
  const sigOk = sameSignature(expected, got)
  if (titleOk && sigOk) return { pass: true, detail: `标题「${normalizeText(got.title)}」；表头「${(got.headers ?? []).join(' / ')}」` }
  return {
    pass: false,
    detail: `记下的标题「${normalizeText(expected.title)}」、表头「${(expected.headers ?? []).join(' / ')}」、${expected.rowCount} 行；现在标题「${normalizeText(got.title)}」、表头「${(got.headers ?? []).join(' / ')}」、${got.rowCount ?? '?'} 行`,
  }
}

/** Questions selected by --only. Unknown ids are dropped. */
export function selectQuestions(only, list = QUESTIONS) {
  if (only === undefined || only === null || only === '') return list.map(item => ({ ...item }))
  const wanted = new Set(String(only).split(',').map(item => item.trim()).filter(Boolean))
  return list.filter(item => wanted.has(item.id)).map(item => ({ ...item }))
}

/** Questions from a --questions file: a non-empty array of { id, question } with distinct ids. */
export function readQuestions(text) {
  const list = JSON.parse(text)
  if (!Array.isArray(list) || list.length === 0) throw new Error('--questions file must be a non-empty JSON array')
  const ids = new Set()
  for (const item of list) {
    if (typeof item?.id !== 'string' || !item.id || typeof item?.question !== 'string' || !item.question) throw new Error('--questions rows need id and question strings')
    if (ids.has(item.id)) throw new Error(`--questions has id ${item.id} twice`)
    ids.add(item.id)
  }
  return list.map(item => ({ id: item.id, question: item.question }))
}

/** Widget title, and the new board's title (the host copies the widget title when no board title is sent). */
export function boardTitle(id) {
  return `验收-${id}`
}

/**
 * One option of 本对话的结果: `N. 标题（HH:mm）`.
 * @param label - the option's text.
 * @returns the 1-based place and the result title, or null when the label is not that shape.
 */
export function parseResultOption(label) {
  const text = normalizeText(label)
  const match = /^(\d+)\.\s*(.*)（\d{2}:\d{2}）$/u.exec(text)
  if (!match) return null
  const title = match[2].trim()
  if (!title) return null
  return { n: Number(match[1]), title }
}

/** Detail prefix when checks 4 and 5 run on a result other than the one that was on screen. */
export function switchedResultDetail(n, title, detail) {
  const note = `当前结果不能重算，改用第 ${n} 个「${title}」`
  const rest = String(detail ?? '').trim()
  return rest ? `${note}。${rest}` : note
}

/**
 * rerunSame timed out waiting for 数据没有变化. Quote the right panel's status and alert text, 200 字 each.
 * @param statusText - `[role="status"]` text.
 * @param alertText - `[role="alert"]` text.
 */
export function rerunTimeoutDetail(statusText, alertText) {
  const clip = value => normalizeText(value).slice(0, 200)
  const status = clip(statusText)
  const alert = clip(alertText)
  const parts = []
  if (status) parts.push(`status「${status}」`)
  if (alert) parts.push(`alert「${alert}」`)
  return `等不到「${UNCHANGED}」；${parts.length ? parts.join('；') : '右侧没有提示'}`
}

/** A check whose premise did not hold. pass:null is listed and does not fail the total. */
export function unmetPremise(item) {
  return { pass: null, detail: `前提不满足：${item}` }
}

/** Checks 4 and 5 when every result in the conversation refuses 按原条件重算. */
export const NO_RERUNNABLE_DETAIL = '本对话没有能重算的结果'

/**
 * Viewport list. The live run is one 1440 light shot. --shots-only adds the other three.
 * @param shotsOnly - true for the supplement pass.
 */
export function shotPlan(shotsOnly) {
  if (shotsOnly) {
    return [
      { width: 1440, height: 1100, dark: true, suffix: '1440-dark' },
      { width: 390, height: 844, dark: false, suffix: '390' },
      { width: 390, height: 844, dark: true, suffix: '390-dark' },
    ]
  }
  return [{ width: 1440, height: 1100, dark: false, suffix: '1440' }]
}

/**
 * Parse argv. url defaults to DSA_URL or http://127.0.0.1:3080, same as the other screenshot scripts.
 * @param argv - arguments after the program name.
 */
export function parseArgs(argv) {
  const flags = {}
  const positionals = []
  for (const arg of argv) {
    if (!arg.startsWith('--')) {
      positionals.push(arg)
      continue
    }
    const body = arg.slice(2)
    const eq = body.indexOf('=')
    if (eq === -1) flags[body] = true
    else flags[body.slice(0, eq)] = body.slice(eq + 1)
  }
  if (flags.only === true) throw new Error('--only needs a comma-separated id list')
  let turnMinutes = 20
  if (flags['turn-minutes'] !== undefined) {
    if (flags['turn-minutes'] === true) throw new Error('--turn-minutes needs a number')
    turnMinutes = Number(flags['turn-minutes'])
    if (!Number.isFinite(turnMinutes) || turnMinutes <= 0) throw new Error('--turn-minutes must be a positive number')
  }
  if (flags.questions === true) throw new Error('--questions needs a file')
  const list = typeof flags.questions === 'string' ? readQuestions(readFileSync(flags.questions, 'utf8')) : QUESTIONS
  const questions = selectQuestions(typeof flags.only === 'string' ? flags.only : undefined, list)
  if (questions.length === 0) throw new Error('--only matched no question')
  const [outArg, urlArg] = positionals
  return {
    out: outArg ?? 'board-screenshots',
    url: urlArg ?? process.env.DSA_URL ?? 'http://127.0.0.1:3080',
    turnMs: turnMinutes * 60_000,
    shotsOnly: flags['shots-only'] !== undefined,
    questions,
  }
}

/** One question row before any check has run. */
export function blankQuestion(item) {
  return {
    id: item.id,
    question: item.question,
    session: '',
    signature: null,
    turnDetail: '',
    checks: Object.fromEntries(CHECK_NAMES.map(name => [name, null])),
  }
}

/**
 * board-check.json body. A check left unset is a failure ("这项没有跑").
 * pass:null (disabled rerun, or 前提不满足) is kept in the json and does not fail the total — only pass:false does.
 * A question whose turn timed out is stored with turnEnded:false.
 * @param questions - live question rows.
 */
export function reportOf(questions) {
  const rows = questions.map(question => {
    const checks = Object.fromEntries(CHECK_NAMES.map(name => [name, question.checks[name] ?? { pass: false, detail: '这项没有跑' }]))
    const row = {
      id: question.id,
      question: question.question,
      session: question.session ?? '',
      ...(question.turnEnded === false ? { turnEnded: false } : {}),
      checks,
    }
    if (question.signature) {
      row.signature = {
        title: question.signature.title,
        headers: question.signature.headers,
        rows: question.signature.rows,
        rowCount: question.signature.rowCount,
      }
    }
    return row
  })
  const pass = rows.every(row => CHECK_NAMES.every(name => row.checks[name].pass === true || row.checks[name].pass === null))
  return { pass, questions: rows }
}

function oneLine(error) {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/\s+/gu, ' ').slice(0, 300)
}

function log(message) {
  process.stdout.write(`${message}\n`)
}

function logCheck(id, name, check) {
  const mark = !check ? 'fail' : check.pass === null ? 'null' : check.pass ? 'pass' : 'fail'
  log(`${id} ${name}: ${mark} ${check?.detail ?? '这项没有跑'}`)
}

async function guard(fn) {
  try {
    return await fn()
  } catch (error) {
    return { pass: false, detail: oneLine(error) }
  }
}

function articleOf(page) {
  return page.getByRole('article', { name: RESULT_ARTICLE, exact: true })
}

/** First plain span of a session row is its title (the slot span has children; the time span comes after). */
function readSelectedSessionTitle() {
  const row = document.querySelector('[role="treeitem"][aria-selected="true"]')
  if (!row) return ''
  for (const child of row.children) {
    if (child.tagName !== 'SPAN' || child.children.length > 0) continue
    const text = child.textContent.trim()
    if (text) return text
  }
  return ''
}

function sessionListed(title) {
  for (const row of document.querySelectorAll('[role="treeitem"]')) {
    for (const child of row.children) {
      if (child.tagName !== 'SPAN' || child.children.length > 0) continue
      if (child.textContent.trim() === title) return true
    }
  }
  return false
}

function clickSessionTitle(title) {
  for (const row of document.querySelectorAll('[role="treeitem"]')) {
    for (const child of row.children) {
      if (child.tagName !== 'SPAN' || child.children.length > 0) continue
      if (child.textContent.trim() !== title) continue
      row.scrollIntoView({ block: 'nearest' })
      row.click()
      return true
    }
  }
  return false
}

/**
 * Panel title + first table, and one card per conversation table (document order).
 * The title is read upward from that table, not from the 在右侧查看 button's container:
 * the nearest ancestor that has an h2/h3/h4 and no other card's table, or, when the table
 * sits in a tabpanel, the card title above that tab's name. matchCard then keeps the last
 * table that matches the panel (the reply card at the end of the turn, not the tool step
 * and not the earlier 数据体检卡).
 */
function readSurfacesInPage() {
  const visible = el => {
    if (!(el instanceof Element)) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    return el.getClientRects().length > 0
  }
  const inResult = el => Boolean(el.closest('article[aria-label="结果"]'))
  // “N 行” / “共 N 行” is the declared total. Folding hides different numbers of <tr> on the panel (20),
  // the widget (10) and the card (5), so the visible row count is not the signature.
  const declaredCount = frame => {
    if (!frame) return ''
    let labeled = ''
    for (const el of frame.querySelectorAll('span, p, div')) {
      if (el.children.length > 0) continue
      const text = (el.textContent ?? '').trim()
      if (/^共\s*\d+\s*行/u.test(text)) return text
      if (!labeled && /^\d[\d,]*\s*行$/u.test(text)) labeled = text
    }
    return labeled || ((frame.innerText ?? '').match(/共\s*\d+\s*行[^\n]*/u)?.[0] ?? '')
  }
  const payload = root => {
    const table = [...root.querySelectorAll('table')].find(visible)
    if (table) {
      const frame = table.closest('section') ?? table.parentElement
      return {
        headers: [...table.querySelectorAll('thead th')].map(el => el.innerText),
        rows: [...table.querySelectorAll('tbody tr')].map(el => el.innerText),
        countText: declaredCount(frame),
      }
    }
    const heads = [...root.querySelectorAll('[data-column-heads]')].find(visible)
    if (!heads) return null
    const list = heads.nextElementSibling
    const rows = list && visible(list) ? [...list.children].filter(visible).map(el => el.innerText) : []
    const frame = heads.parentElement
    const diffNote = frame?.innerText?.match(/共\s*\d+\s*个差异[^\n]*/u)?.[0] ?? ''
    return {
      headers: [...heads.querySelectorAll('[data-column-head]')].map(el => el.innerText),
      rows,
      countText: declaredCount(frame) || diffNote,
    }
  }
  const tablePayload = anchor => {
    if (anchor.matches('table')) {
      const frame = anchor.closest('section') ?? anchor.parentElement
      return {
        headers: [...anchor.querySelectorAll('thead th')].map(node => node.innerText),
        rows: [...anchor.querySelectorAll('tbody tr')].map(node => node.innerText),
        countText: declaredCount(frame),
      }
    }
    const list = anchor.nextElementSibling
    const rows = list && visible(list) ? [...list.children].filter(visible).map(node => node.innerText) : []
    const frame = anchor.parentElement
    const diffNote = frame?.innerText?.match(/共\s*\d+\s*个差异[^\n]*/u)?.[0] ?? ''
    return {
      headers: [...anchor.querySelectorAll('[data-column-head]')].map(node => node.innerText),
      rows,
      countText: declaredCount(frame) || diffNote,
    }
  }
  // Turn-tail cards mark themselves. A tool step's card is the disclosure that owns the table.
  const cardOf = el => el.closest('[data-dsa-card]')
  const disclosureRoot = el => {
    let current = el.parentElement
    while (current && current !== document.body) {
      if (current.querySelector('article[aria-label="结果"]')) return null
      for (const child of current.children) {
        const row = child.getAttribute?.('role') === 'button' && child.hasAttribute('aria-expanded')
          ? child
          : [...child.children].find(node => node.getAttribute?.('role') === 'button' && node.hasAttribute('aria-expanded'))
        if (row && !row.contains(el)) return current
      }
      current = current.parentElement
    }
    return null
  }
  const sameCard = (node, anchor) => {
    if (node === anchor) return true
    const nodeCard = cardOf(node)
    const anchorCard = cardOf(anchor)
    if (nodeCard || anchorCard) return nodeCard === anchorCard
    const nodeRoot = disclosureRoot(node)
    const anchorRoot = disclosureRoot(anchor)
    if (nodeRoot || anchorRoot) return nodeRoot === anchorRoot
    return true
  }
  const otherCardTable = (container, anchor) => {
    for (const node of container.querySelectorAll('table, [data-column-heads]')) {
      if (node === anchor || anchor.contains(node) || node.contains(anchor)) continue
      if (!visible(node)) continue
      if (!sameCard(node, anchor)) return true
    }
    return false
  }
  const ownHeadings = (container, anchor) => [...container.querySelectorAll('h2, h3, h4')].filter(heading => {
    if (heading.closest('article[aria-label="结果"]')) return false
    return sameCard(heading, anchor)
  })
  // Nearest ancestor that itself has a heading and does not contain another card's table.
  const nearestHeadings = anchor => {
    let el = anchor.parentElement
    while (el && el !== document.body) {
      if (el.querySelector('article[aria-label="结果"]')) break
      const headings = ownHeadings(el, anchor)
      if (headings.length && !otherCardTable(el, anchor)) return headings.map(heading => heading.innerText)
      el = el.parentElement
    }
    return []
  }
  // Table inside a tabpanel: the card heading above the tab name, else the frame's own title, else the tab name.
  const tabTitle = anchor => {
    const tabpanel = anchor.closest('[role="tabpanel"]')
    if (!tabpanel || inResult(tabpanel)) return []
    const tabId = tabpanel.getAttribute('aria-labelledby') || ''
    const tab = tabId ? document.getElementById(tabId) : null
    const marker = tab || tabpanel
    const scope = cardOf(anchor) || disclosureRoot(anchor) || tabpanel.parentElement
    const above = scope ? [...scope.querySelectorAll('h2, h3, h4')].filter(heading => {
      if (heading.closest('article[aria-label="结果"]')) return false
      if (!sameCard(heading, anchor)) return false
      return Boolean(heading.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING)
    }) : []
    if (above.length) return [above[above.length - 1].innerText]
    let el = anchor.parentElement
    while (el && el !== document.body) {
      if (el.querySelector('article[aria-label="结果"]')) break
      if (el.tagName === 'SECTION' && el.getAttribute('aria-label') && !el.querySelector('[role="tablist"]') && sameCard(el, anchor)) {
        return [el.getAttribute('aria-label')]
      }
      el = el.parentElement
    }
    const tabText = (tab?.innerText ?? '').trim()
    return tabText ? [tabText] : []
  }
  const stepText = anchor => {
    const root = cardOf(anchor) || disclosureRoot(anchor)
    if (!root) return ''
    for (const child of root.children) {
      const row = child.getAttribute?.('role') === 'button' && child.hasAttribute('aria-expanded')
        ? child
        : [...child.children].find(node => node.getAttribute?.('role') === 'button' && node.hasAttribute('aria-expanded'))
      if (row && !row.contains(anchor)) return row.innerText ?? ''
    }
    return ''
  }
  const article = document.querySelector('article[aria-label="结果"]')
  const panel = article && visible(article)
    ? { title: article.querySelector('h2')?.innerText ?? '', table: payload(article) }
    : null
  // One card per table, in document order, so the reply at the end of the turn comes last.
  // The 在右侧查看 button's box also holds the earlier 数据体检卡, so it is not a title source.
  const cards = [...document.querySelectorAll('table, [data-column-heads]')].filter(anchor => visible(anchor) && !inResult(anchor)).map(anchor => {
    const headings = nearestHeadings(anchor)
    return {
      headings: headings.length ? headings : tabTitle(anchor),
      rowText: stepText(anchor),
      tables: [tablePayload(anchor)],
    }
  })
  return { panel, cards }
}

/** Widget section: its error alert, if the failure line is showing, and its first table. */
function readWidgetInPage(root) {
  const visible = el => {
    if (!(el instanceof Element)) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    return el.getClientRects().length > 0
  }
  const declaredCount = frame => {
    if (!frame) return ''
    let labeled = ''
    for (const el of frame.querySelectorAll('span, p, div')) {
      if (el.children.length > 0) continue
      const text = (el.textContent ?? '').trim()
      if (/^共\s*\d+\s*行/u.test(text)) return text
      if (!labeled && /^\d[\d,]*\s*行$/u.test(text)) labeled = text
    }
    return labeled || ((frame.innerText ?? '').match(/共\s*\d+\s*行[^\n]*/u)?.[0] ?? '')
  }
  const alert = [...root.querySelectorAll('[role="alert"]')].find(visible)
  const table = [...root.querySelectorAll('table')].find(visible)
  if (!table) {
    const heads = [...root.querySelectorAll('[data-column-heads]')].find(visible)
    if (!heads) return { alert: alert?.innerText ?? '', table: null }
    const list = heads.nextElementSibling
    const rows = list && visible(list) ? [...list.children].filter(visible).map(el => el.innerText) : []
    const frame = heads.parentElement
    const diffNote = frame?.innerText?.match(/共\s*\d+\s*个差异[^\n]*/u)?.[0] ?? ''
    return {
      alert: alert?.innerText ?? '',
      table: {
        headers: [...heads.querySelectorAll('[data-column-head]')].map(el => el.innerText),
        rows,
        countText: declaredCount(frame) || diffNote,
      },
    }
  }
  const frame = table.closest('section') ?? table.parentElement
  return {
    alert: alert?.innerText ?? '',
    table: {
      headers: [...table.querySelectorAll('thead th')].map(el => el.innerText),
      rows: [...table.querySelectorAll('tbody tr')].map(el => el.innerText),
      countText: declaredCount(frame),
    },
  }
}

function panelFrom(surfaces) {
  if (!surfaces?.panel) return null
  const signature = surfaces.panel.table ? signatureFromExtract(surfaces.panel.table) : null
  return { title: normalizeText(surfaces.panel.title), signature }
}

function cardsFrom(surfaces) {
  return (surfaces?.cards ?? []).map(card => ({
    titleCandidates: titleCandidatesFrom(card.headings, card.rowText),
    tables: (card.tables ?? []).map(signatureFromExtract),
  }))
}

async function shoot(page, out, name) {
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(out, `${name}.png`) })
  log(`saved ${name}.png`)
}

/** Type a prompt and send it. A first-run workspace picker takes the default directory. */
async function say(page, text) {
  const composer = page.locator('[contenteditable]').last()
  await composer.click()
  const picker = page.getByText('选择工作区目录', { exact: true })
  if (await picker.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
    await page.getByRole('button', { name: '打开', exact: true }).click()
    await picker.waitFor({ state: 'hidden', timeout: 10000 })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    await page.locator('[contenteditable]').last().click()
  }
  await page.keyboard.type(text)
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
}

/** The turn has ended when 发送消息 is back. This script does not click 允许一次. */
async function turnEnded(page, turnMs) {
  const send = page.getByRole('button', { name: '发送消息', exact: true })
  const ended = await send.waitFor({ state: 'visible', timeout: turnMs }).then(() => true, () => false)
  if (ended) return { ended: true, detail: '' }
  const approval = await page.getByRole('button', { name: '允许一次', exact: true }).isVisible().catch(() => false)
  const detail = approval
    ? '回合没有结束，页面上有「允许一次」（规格没有代点审批）'
    : `回合在 ${turnMs / 60_000} 分钟内没有结束`
  return { ended: false, detail }
}

async function newSession(page) {
  await page.getByRole('button', { name: '新建会话' }).first().click()
  await page.waitForTimeout(800)
  const composer = page.locator('[contenteditable]').last()
  if (!(await composer.isVisible().catch(() => false))) {
    await page.locator('[role="treeitem"][aria-selected="true"]').first().click().catch(() => {})
    await composer.waitFor({ state: 'visible', timeout: 10000 })
  }
}

async function waitSessionTitle(page) {
  const deadline = Date.now() + 20_000
  let title = ''
  while (Date.now() < deadline) {
    title = await page.evaluate(readSelectedSessionTitle)
    if (title && title !== '新会话' && title !== '未命名') return title
    await page.waitForTimeout(500)
  }
  return title
}

/** Open a session by the exact sidebar title, expanding the left sidebar and 展开其余 N 个会话 as needed. */
async function openSession(page, title) {
  const width = page.viewportSize()?.width ?? 1440
  if (!(await page.evaluate(sessionListed, title))) {
    await page.getByRole('button', { name: '打开侧边栏' }).first().click().catch(() => {})
    await page.waitForTimeout(400)
  }
  for (let i = 0; i < 20 && !(await page.evaluate(sessionListed, title)); i++) {
    const more = page.getByText(/^展开其余 \d+ 个会话$/u).first()
    if (!(await more.isVisible().catch(() => false))) break
    await more.click()
    await page.waitForTimeout(400)
  }
  const clicked = await page.evaluate(clickSessionTitle, title)
  if (!clicked) throw new Error(`侧边栏没有会话「${title}」`)
  if (width < 768) {
    const collapse = page.getByRole('button', { name: '收起侧边栏' }).first()
    if (await collapse.isVisible().catch(() => false)) await collapse.click()
  }
  await page.getByRole('button', { name: '发送消息', exact: true }).waitFor({ timeout: 30_000 }).catch(() => {})
  await page.waitForTimeout(800)
}

/** Unfold tool groups and collapsed step rows so the card next to 在右侧查看 is in the DOM. Does not press that button. */
async function expandAroundResults(page) {
  for (const button of await page.getByRole('button', { name: /已调用工具/u }).all()) {
    if ((await button.getAttribute('aria-expanded')) === 'false') await button.click().catch(() => {})
  }
  await page.waitForTimeout(500)
  const buttons = page.locator(`button[aria-label="${OPEN_RIGHT}"]`)
  const count = await buttons.count()
  for (let i = 0; i < count; i++) {
    const row = buttons.nth(i).locator('xpath=..').locator('[role="button"][aria-expanded="false"]')
    if (await row.count()) await row.first().click().catch(() => {})
  }
  await page.waitForTimeout(500)
}

async function settlePanel(page, timeout) {
  const article = articleOf(page)
  const shown = await article.waitFor({ state: 'visible', timeout }).then(() => true, () => false)
  if (!shown) return false
  await article.getByText('正在读取结果…', { exact: true }).waitFor({ state: 'hidden', timeout }).catch(() => {})
  await article.locator('h2').first().waitFor({ state: 'visible', timeout }).catch(() => {})
  return true
}

async function checkAutoOpen(page, record) {
  const shown = await settlePanel(page, 15_000)
  if (shown) return { pass: true, detail: 'article[aria-label="结果"] 可见' }
  const extra = record.turnDetail ? `；${record.turnDetail}` : ''
  return { pass: false, detail: `回合结束时右侧结果标签没有打开${extra}` }
}

async function checkMatches(page, record) {
  if (!(await settlePanel(page, 20_000))) return { pass: false, detail: '右侧没有结果标签' }
  await expandAroundResults(page)
  const surfaces = await page.evaluate(readSurfacesInPage)
  const panel = panelFrom(surfaces)
  if (panel?.signature) record.signature = { title: panel.title, ...panel.signature }
  if (!panel) return { pass: false, detail: '右侧没有结果标签' }
  return matchCard(panel.title, panel.signature, cardsFrom(surfaces))
}

async function checkReload(page, record) {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '新建会话' }).first().waitFor({ timeout: 30_000 })
  if (!(await settlePanel(page, 20_000))) return { pass: false, detail: '刷新后结果标签不在' }
  if (!record.signature) return { pass: false, detail: '刷新后结果标签还在，但第 2 项没有记下表签名' }
  const panel = panelFrom(await page.evaluate(readSurfacesInPage))
  if (!panel?.signature) return { pass: false, detail: '刷新后右侧没有表' }
  return matchReload(record.signature, { title: panel.title, ...panel.signature })
}

function resultList(page) {
  return page.locator(RESULT_LIST)
}

async function readResultOptions(select) {
  return select.evaluate(node => [...node.options].map(option => ({
    value: option.value,
    label: (option.textContent ?? '').trim(),
  })))
}

/** ready, or why 按原条件重算 cannot be clicked. */
async function rerunState(page) {
  const article = articleOf(page)
  if (!(await article.isVisible().catch(() => false))) return { kind: 'missing-panel' }
  const button = article.getByRole('button', { name: '按原条件重算', exact: true })
  if (!(await button.isVisible().catch(() => false))) return { kind: 'missing-button' }
  if (!(await button.isDisabled())) return { kind: 'ready' }
  const reason = ((await button.getAttribute('title')) ?? '').trim() || '没有写原因'
  return { kind: 'disabled', reason }
}

/** Table signature of the result on screen. Null when that result has no table. */
async function readPanelSignature(page) {
  const panel = panelFrom(await page.evaluate(readSurfacesInPage))
  if (!panel?.signature?.headers?.length) return null
  return { title: panel.title, ...panel.signature }
}

/** Option n is selected and its snapshot has finished loading. */
async function waitShownResult(page, n) {
  const article = articleOf(page)
  await article.getByText(new RegExp(`第\\s*${n}\\s*个，共`)).first().waitFor({ timeout: 15_000 })
  const loading = article.getByText('正在读取结果…', { exact: true })
  const flashed = await loading.waitFor({ state: 'visible', timeout: 1500 }).then(() => true, () => false)
  if (flashed) await loading.waitFor({ state: 'hidden', timeout: 20_000 })
  await article.getByRole('button', { name: '按原条件重算', exact: true }).waitFor({ state: 'visible', timeout: 20_000 })
}

/**
 * Checks 4 and 5 need a result whose 按原条件重算 is enabled. A v1 render card disables it.
 * Walk 本对话的结果 from the last option backward. `choice.restore` is set as soon as the selection moves.
 * @param choice - mutable `{ restore }` so a later failure still switches back.
 */
async function chooseRerunnable(page, choice) {
  const state = await rerunState(page)
  if (state.kind !== 'disabled' || state.reason !== NOT_RERUNNABLE_REASON) return { useCurrent: true }
  const select = resultList(page)
  if (!(await select.isVisible().catch(() => false))) return { none: true }
  const options = await readResultOptions(select)
  if (options.length === 0) return { none: true }
  const startValue = await select.inputValue()
  for (let index = options.length - 1; index >= 0; index -= 1) {
    const option = options[index]
    const parsed = parseResultOption(option.label)
    const n = parsed?.n ?? index + 1
    if (option.value !== startValue) {
      await select.selectOption({ value: option.value })
      choice.restore = true
    }
    await waitShownResult(page, n)
    const next = await rerunState(page)
    if (next.kind === 'missing-panel') throw new Error('右侧没有结果标签，不能重算')
    if (next.kind !== 'ready') continue
    if (option.value === startValue) return { useCurrent: true }
    const heading = normalizeText(await articleOf(page).locator('h2').first().innerText().catch(() => ''))
    const title = parsed?.title || heading || normalizeText(option.label)
    return { n, title, signature: await readPanelSignature(page) }
  }
  return { none: true }
}

async function ensureResultList(page, record) {
  const select = resultList(page)
  if (await select.isVisible().catch(() => false)) return select
  await page.getByRole('button', { name: '打开右侧边栏', exact: true }).click().catch(() => {})
  if (await select.isVisible().catch(() => false)) return select
  if (record.session) {
    await openSession(page, record.session)
    await settlePanel(page, 15_000)
  }
  if (await select.isVisible().catch(() => false)) return select
  return null
}

/** Put the right panel back on the last result so check 6 still sees the result check 2 recorded. */
async function restoreLastResult(page, record) {
  const select = await ensureResultList(page, record)
  if (!select) return
  const options = await readResultOptions(select)
  if (options.length === 0) return
  const last = options[options.length - 1]
  const parsed = parseResultOption(last.label)
  if ((await select.inputValue()) !== last.value) await select.selectOption({ value: last.value })
  await waitShownResult(page, parsed?.n ?? options.length)
}

async function runRerunAndSave(page, record, args) {
  const choice = { restore: false }
  try {
    const picked = await chooseRerunnable(page, choice)
    if (picked.none) {
      record.checks.rerunSame = { pass: null, detail: NO_RERUNNABLE_DETAIL }
      record.checks.saveToBoard = { pass: false, detail: NO_RERUNNABLE_DETAIL }
      return
    }
    if (picked.useCurrent) {
      record.checks.rerunSame = await guard(() => checkRerun(page))
      record.checks.saveToBoard = await guard(() => checkSave(page, record, args))
      return
    }
    const rerun = await guard(() => checkRerun(page))
    const save = await guard(() => checkSave(page, record, args, picked.signature))
    record.checks.rerunSame = { ...rerun, detail: switchedResultDetail(picked.n, picked.title, rerun.detail) }
    record.checks.saveToBoard = { ...save, detail: switchedResultDetail(picked.n, picked.title, save.detail) }
  } catch (error) {
    const detail = oneLine(error)
    if (!record.checks.rerunSame) record.checks.rerunSame = { pass: false, detail }
    if (!record.checks.saveToBoard) record.checks.saveToBoard = { pass: false, detail }
  } finally {
    if (choice.restore) {
      await restoreLastResult(page, record).catch(error => { log(`${record.id} 切回最后结果: ${oneLine(error)}`) })
    }
  }
}

async function checkRerun(page) {
  const article = articleOf(page)
  if (!(await article.isVisible().catch(() => false))) return { pass: false, detail: '右侧没有结果标签，不能重算' }
  const button = article.getByRole('button', { name: '按原条件重算', exact: true })
  if (!(await button.isVisible().catch(() => false))) return { pass: false, detail: '找不到「按原条件重算」' }
  if (await button.isDisabled()) {
    const reason = (await button.getAttribute('title')) || '没有写原因'
    return { pass: null, detail: `按钮置灰：${reason}` }
  }
  await button.click()
  const deadline = Date.now() + RERUN_WAIT_MS
  while (Date.now() < deadline) {
    const unchanged = article.locator('[role="status"]').filter({ hasText: UNCHANGED })
    if (await unchanged.first().isVisible().catch(() => false)) return { pass: true, detail: UNCHANGED }
    const changed = article.locator('[role="status"]').filter({ hasText: '处数字有变化' })
    if (await changed.first().isVisible().catch(() => false)) return { pass: false, detail: normalizeText(await changed.first().innerText()) }
    const alert = article.locator('[role="alert"]')
    if (await alert.first().isVisible().catch(() => false)) return { pass: false, detail: normalizeText(await alert.first().innerText()) }
    await page.waitForTimeout(500)
  }
  return { pass: false, detail: rerunTimeoutDetail(await roleText(article, 'status'), await roleText(article, 'alert')) }
}

/** Joined text of one role inside the right panel. The caller clips it. */
async function roleText(root, role) {
  const locator = root.locator(`[role="${role}"]`)
  const count = await locator.count()
  const parts = []
  for (let i = 0; i < count; i += 1) {
    const text = normalizeText(await locator.nth(i).innerText().catch(() => ''))
    if (text) parts.push(text)
  }
  return parts.join(' ')
}

async function waitWidgetIdle(widget, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const busy = await widget.getAttribute('aria-busy').catch(() => null)
    const running = await widget.getByText('正在按原条件重算…', { exact: true }).isVisible().catch(() => false)
    if (busy === 'false' && !running) return true
    await widget.page().waitForTimeout(400)
  }
  return false
}

/**
 * Save the result on screen. `compared`, when passed, is the signature re-read after picking a
 * rerunnable result. Omitted, check 5 keeps comparing with the signature check 2 recorded.
 */
async function checkSave(page, record, args, compared) {
  const title = boardTitle(record.id)
  const article = articleOf(page)
  if (!(await article.isVisible().catch(() => false))) return { pass: false, detail: '右侧没有结果标签，不能存为看板' }
  const save = article.getByRole('button', { name: '存为看板', exact: true })
  if (!(await save.isVisible().catch(() => false))) return { pass: false, detail: '找不到「存为看板」' }
  if (await save.isDisabled()) {
    const reason = (await save.getAttribute('title')) || '没有写原因'
    return { pass: false, detail: `「存为看板」按钮置灰：${reason}` }
  }
  await save.click()
  const form = article.locator('form')
  await form.waitFor({ state: 'visible', timeout: 8000 })
  await form.getByLabel('组件标题').fill(title)
  await form.getByLabel('存到').selectOption({ label: '新看板' })
  await form.getByRole('button', { name: '保存', exact: true }).click()
  const open = article.getByRole('button', { name: '打开看板', exact: true })
  const opened = await open.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false)
  if (!opened) {
    const alert = normalizeText(await article.locator('[role="alert"]').first().innerText().catch(() => ''))
    return { pass: false, detail: alert ? `保存失败：${alert}` : '保存后没有出现「打开看板」' }
  }
  await open.click()
  await page.getByRole('heading', { name: '数据分析', level: 1 }).waitFor({ timeout: 15_000 })
  const widget = page.locator(`section[aria-label="${title}"][aria-busy]`)
  const found = await widget.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false)
  if (!found) return { pass: false, detail: `看板页没有组件 section[aria-label="${title}"]` }
  const idle = await waitWidgetIdle(widget, WIDGET_WAIT_MS)
  await widget.scrollIntoViewIfNeeded().catch(() => {})
  await shoot(page, args.out, `${record.id}-board-${args.suffix}`)
  if (!idle) return { pass: false, detail: '看板组件一直停在「正在按原条件重算…」' }
  const data = await widget.evaluate(readWidgetInPage)
  if (normalizeText(data.alert)) return { pass: false, detail: `组件报错：${normalizeText(data.alert)}` }
  if (!data.table) return { pass: false, detail: '看板上没有表' }
  const signature = compared === undefined ? record.signature : compared
  if (!signature) return { pass: false, detail: compared === undefined ? '第 2 项没有记下表签名' : '改用的结果右侧没有表' }
  return matchWidget(signature, signatureFromExtract(data.table))
}

async function checkCross(page, record) {
  if (!record.session) return { pass: false, detail: '没有记下会话标题' }
  if (!record.signature) return { pass: false, detail: '第 2 项没有记下表签名' }
  await openSession(page, record.session)
  if (!(await settlePanel(page, 15_000))) return { pass: false, detail: '打开会话后右侧结果标签没有出现' }
  const panel = panelFrom(await page.evaluate(readSurfacesInPage))
  if (!panel?.signature) return { pass: false, detail: '打开会话后右侧没有表' }
  return matchReload(record.signature, { title: panel.title, ...panel.signature })
}

async function closeResultTab(page) {
  const tab = page.getByRole('tab', { name: /^结果/u }).first()
  if (!(await tab.isVisible().catch(() => false))) return false
  await tab.getByRole('button', { name: '关闭', exact: true }).click()
  await articleOf(page).waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  return true
}

async function checkNoPopup(page, record) {
  if (!record.session) return { pass: false, detail: '没有记下会话标题' }
  await openSession(page, record.session)
  await page.waitForTimeout(2000)
  const article = articleOf(page)
  if (!(await article.isVisible().catch(() => false))) return { pass: true, detail: '重新打开后，结果标签没有弹出' }
  const title = normalizeText(await article.locator('h2').first().innerText().catch(() => ''))
  return { pass: false, detail: `打开旧会话后结果标签自己出现了${title ? `，标题「${title}」` : ''}` }
}

async function runQuestion(page, record, args) {
  const early = ['autoOpen', 'matchesCard', 'survivesReload', 'rerunSame', 'saveToBoard']
  try {
    await newSession(page)
    await say(page, record.question)
    await page.getByRole('button', { name: '停止生成', exact: true }).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {})
    const turn = await turnEnded(page, args.turnMs)
    await page.getByText(/深度求索中/u).first().waitFor({ state: 'hidden', timeout: 60_000 }).catch(() => {})
    await page.waitForTimeout(1500)
    record.session = await waitSessionTitle(page)
    record.turnEnded = turn.ended
    record.turnDetail = turn.detail
    log(`${record.id} session: ${record.session || '(空)'}`)
    if (!turn.ended) log(`${record.id}: ${turn.detail}`)
  } catch (error) {
    const detail = oneLine(error)
    for (const name of early) record.checks[name] = { pass: false, detail }
    log(`${record.id}: ${detail}`)
    return
  }
  record.checks.autoOpen = await guard(() => checkAutoOpen(page, record))
  if (record.checks.autoOpen.pass !== true) {
    for (const name of ['matchesCard', 'survivesReload', 'rerunSame', 'saveToBoard']) record.checks[name] = unmetPremise('autoOpen')
    await shoot(page, args.out, `${record.id}-${args.suffix}`).catch(error => { log(`shot ${record.id}: ${oneLine(error)}`) })
  } else {
    record.checks.matchesCard = await guard(() => checkMatches(page, record))
    await shoot(page, args.out, `${record.id}-${args.suffix}`).catch(error => { log(`shot ${record.id}: ${oneLine(error)}`) })
    record.checks.survivesReload = await guard(() => checkReload(page, record))
    await runRerunAndSave(page, record, args)
  }
  for (const name of early) logCheck(record.id, name, record.checks[name])
}

async function runCross(page, questions) {
  for (const record of questions) {
    if (record.checks.autoOpen && record.checks.autoOpen.pass !== true) record.checks.noCrossTalk = unmetPremise('autoOpen')
    else record.checks.noCrossTalk = await guard(() => checkCross(page, record))
    logCheck(record.id, 'noCrossTalk', record.checks.noCrossTalk)
  }
  for (const record of questions) {
    if (!record.session) {
      record.checks.oldNoPopup = { pass: false, detail: '没有记下会话标题' }
      continue
    }
    try {
      await openSession(page, record.session)
      const tab = page.getByRole('tab', { name: /^结果/u }).first()
      // A session that never opened a 结果 tab has nothing to close. Reopen it below and check it stays closed.
      if (!(await tab.isVisible().catch(() => false))) continue
      const closed = await closeResultTab(page)
      if (!closed) record.checks.oldNoPopup = { pass: false, detail: '找不到结果标签的「关闭」' }
    } catch (error) {
      record.checks.oldNoPopup = { pass: false, detail: oneLine(error) }
    }
  }
  for (const record of questions) {
    if (record.checks.oldNoPopup) {
      logCheck(record.id, 'oldNoPopup', record.checks.oldNoPopup)
      continue
    }
    record.checks.oldNoPopup = await guard(() => checkNoPopup(page, record))
    logCheck(record.id, 'oldNoPopup', record.checks.oldNoPopup)
  }
}

function writeReport(out, questions) {
  const report = reportOf(questions)
  writeFileSync(join(out, 'board-check.json'), `${JSON.stringify(report, null, 2)}\n`)
  return report
}

async function runChecks(browser, args, plan) {
  const context = await browser.newContext({
    locale: 'zh-CN',
    colorScheme: 'light',
    viewport: { width: plan.width, height: plan.height },
  })
  const page = await context.newPage()
  page.on('pageerror', error => { log(`pageerror: ${oneLine(error)}`) })
  page.on('console', message => {
    if (message.type() === 'error' && !/favicon|Failed to load resource/u.test(message.text())) log(`console: ${message.text().slice(0, 200)}`)
  })
  const questions = args.questions.map(blankQuestion)
  try {
    await page.goto(args.url, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '新建会话' }).first().waitFor({ timeout: 30_000 })
    for (const record of questions) {
      await runQuestion(page, record, args)
      writeReport(args.out, questions)
    }
    await runCross(page, questions)
  } catch (error) {
    log(`stopped: ${oneLine(error)}`)
    for (const record of questions) {
      for (const name of CHECK_NAMES) {
        if (!record.checks[name]) record.checks[name] = { pass: false, detail: oneLine(error) }
      }
    }
  } finally {
    const report = writeReport(args.out, questions)
    const skipped = []
    for (const row of report.questions) {
      for (const name of CHECK_NAMES) {
        if (row.checks[name]?.pass === null) skipped.push(`${row.id} ${name}（${row.checks[name].detail}）`)
      }
    }
    log(`board-check: ${report.pass ? 'pass' : 'fail'}${skipped.length ? `；null：${skipped.join('；')}` : ''} ${join(args.out, 'board-check.json')}`)
    await context.close()
  }
}

/** Show the result for a photograph of an old session: open the right sidebar, then 在右侧查看 if it is still closed. */
async function revealResult(page) {
  const article = articleOf(page)
  if (await article.isVisible().catch(() => false)) return
  await page.getByRole('button', { name: '打开右侧边栏', exact: true }).click().catch(() => {})
  if (await article.isVisible().catch(() => false)) return
  await expandAroundResults(page)
  const open = page.locator(`button[aria-label="${OPEN_RIGHT}"]`).last()
  if (await open.isVisible().catch(() => false)) await open.click()
  await settlePanel(page, 15_000)
}

async function openSavedBoard(page, id) {
  const title = boardTitle(id)
  await page.getByRole('button', { name: '数据分析', exact: true }).first().click()
  await page.getByRole('heading', { name: '数据分析', level: 1 }).waitFor({ timeout: 15_000 })
  await page.getByRole('navigation', { name: '数据分析' }).getByRole('button', { name: '看板', exact: true }).click()
  const back = page.getByRole('button', { name: '全部看板', exact: true })
  if (await back.isVisible().catch(() => false)) await back.click()
  const search = page.getByLabel('搜索看板')
  if (await search.isVisible().catch(() => false)) await search.fill(title)
  await page.getByRole('button', { name: title, exact: true }).first().click()
  const widget = page.locator(`section[aria-label="${title}"][aria-busy]`)
  await widget.waitFor({ state: 'visible', timeout: 20_000 })
  await waitWidgetIdle(widget, WIDGET_WAIT_MS)
  await widget.scrollIntoViewIfNeeded().catch(() => {})
}

function readExistingReport(out) {
  const path = join(out, 'board-check.json')
  if (!existsSync(path)) return null
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    if (!data || !Array.isArray(data.questions)) return null
    return data
  } catch (error) {
    log(`board-check.json: ${oneLine(error)}`)
    return null
  }
}

async function shootExisting(browser, args) {
  const report = readExistingReport(args.out)
  const targets = report?.questions?.length
    ? report.questions.filter(question => question.id && question.session).map(question => ({ id: question.id, session: question.session }))
    : args.questions.map(question => ({ id: question.id, session: question.question }))
  if (!report) log('shots-only: no board-check.json, opening sessions by the question text')
  if (targets.length === 0) {
    log('shots-only: no sessions to open')
    return
  }
  for (const shot of shotPlan(true)) {
    const context = await browser.newContext({
      locale: 'zh-CN',
      colorScheme: shot.dark ? 'dark' : 'light',
      viewport: { width: shot.width, height: shot.height },
    })
    const page = await context.newPage()
    try {
      await page.goto(args.url, { waitUntil: 'domcontentloaded' })
      await page.getByRole('button', { name: '新建会话' }).first().waitFor({ timeout: 30_000 })
      for (const target of targets) {
        try {
          await openSession(page, target.session)
          await revealResult(page)
          await shoot(page, args.out, `${target.id}-${shot.suffix}`)
          await openSavedBoard(page, target.id)
          await shoot(page, args.out, `${target.id}-board-${shot.suffix}`)
        } catch (error) {
          log(`shots ${target.id} ${shot.suffix}: ${oneLine(error)}`)
        }
      }
    } finally {
      await context.close()
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  args.out = resolve(args.out)
  const plan = shotPlan(false)[0]
  args.suffix = plan.suffix
  mkdirSync(args.out, { recursive: true })
  const require = createRequire(join(process.cwd(), 'noop.js'))
  const { chromium } = require('playwright')
  const browser = await chromium.launch()
  try {
    if (args.shotsOnly) await shootExisting(browser, args)
    else await runChecks(browser, args, plan)
  } finally {
    await browser.close()
  }
}

if (invokedDirectly()) {
  main().catch(error => {
    process.stderr.write(`${oneLine(error)}\n`)
    process.exitCode = 1
  })
}
