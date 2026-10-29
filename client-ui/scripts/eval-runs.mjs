// Batch-eval bookkeeping for screenshot-chat.mjs: which session file is this run, whether the
// provider or the network failed, which (id, rep) --resume should skip, and the runs.json row.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

// Codes dsh writes when the provider API itself fails (HTTP or in-band), not when the model
// produced a bad request or unusable output. See llm-deepseek transport.ts providerError.
const PROVIDER_CODES = new Set([
  'SERVER', 'RATE_LIMIT', 'AUTH', 'QUOTA', 'ACCOUNT_QUOTA', 'ACCOUNT_TOKEN_INVALID',
])
// Codes dsh writes for a dropped or silent provider connection, as opposed to a turn the eval
// harness gave up waiting on. TRANSPORT/TIMEOUT come from the adapter transport catch;
// STREAM_CLOSED is the SSE stream ending before message_stop.
const NETWORK_CODES = new Set(['TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED'])

/** Text of a user/message `data.content`, or null when it has no text. */
export function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const parts = []
  for (const block of content) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.length ? parts.join('') : null
}

/** Session id from the first jsonl event, which dsh writes as `{ type: 'session', id }`. */
export function sessionIdFromEvents(events) {
  const header = events?.[0]
  if (!header || header.type !== 'session' || typeof header.id !== 'string' || header.id === '') return null
  return header.id
}

/** Text of the first user/message. Later user/message events are runtime context, not the question. */
export function firstUserMessageText(events) {
  if (!Array.isArray(events)) return null
  const event = events.find(item => item && item.type === 'user/message')
  return contentText(event?.data?.content)
}

export function parseSessionJsonl(text) {
  const events = []
  for (const line of String(text).split('\n')) {
    const trimmed = line.replace(/\r$/, '').trim()
    if (!trimmed) continue
    events.push(JSON.parse(trimmed))
  }
  return events
}

function readZstd(file) {
  try {
    // A corrupt log is not this run; skip it instead of failing the batch. dsh appends one zstd
    // frame per write and zlib stops after the first, so walk every frame.
    const buf = readFileSync(file)
    const parts = []
    for (let off = 0; off < buf.length;) {
      const { buffer, engine } = zstdDecompressSync(buf.subarray(off), { info: true })
      parts.push(buffer)
      if (!engine.bytesWritten) break
      off += engine.bytesWritten
    }
    return Buffer.concat(parts).toString('utf8')
  } catch {
    return null
  }
}

/** Session logs under sessionsDir: one workspace directory, then session-*, then session.v4.jsonl.zstd. */
export function listSessionLogs(sessionsDir) {
  let workspaces
  try { workspaces = readdirSync(sessionsDir, { withFileTypes: true }) } catch { return [] }
  const files = []
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue
    const workspaceDir = join(sessionsDir, workspace.name)
    let sessions
    try { sessions = readdirSync(workspaceDir, { withFileTypes: true }) } catch { continue }
    for (const session of sessions) {
      if (!session.isDirectory() || !session.name.startsWith('session-')) continue
      const file = join(workspaceDir, session.name, 'session.v4.jsonl.zstd')
      if (existsSync(file)) files.push(file)
    }
  }
  return files
}

/**
 * The session whose first user message is `question` and whose log was modified after `startMs`.
 * Several matches: the newest file. No match: null. `sessionId` is null when that file has no header id.
 */
export function matchSession(sessionsDir, question, startMs) {
  const candidates = []
  for (const file of listSessionLogs(sessionsDir)) {
    let mtimeMs
    try { mtimeMs = statSync(file).mtimeMs } catch { continue }
    if (!(mtimeMs > startMs)) continue
    candidates.push({ file, mtimeMs })
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.file < b.file ? 1 : a.file > b.file ? -1 : 0))
  for (const candidate of candidates) {
    const text = readZstd(candidate.file)
    if (text == null) continue
    let events
    try { events = parseSessionJsonl(text) } catch { continue }
    if (firstUserMessageText(events) !== question) continue
    return { sessionId: sessionIdFromEvents(events), events }
  }
  return null
}

function classifyFailure(failure) {
  if (!failure || typeof failure !== 'object') return null
  const code = typeof failure.code === 'string' ? failure.code : ''
  const status = typeof failure.status === 'number' ? failure.status : undefined
  if (NETWORK_CODES.has(code)) return { kind: 'network error', code }
  if (PROVIDER_CODES.has(code) || /^HTTP_\d{3}$/.test(code) || (status !== undefined && status >= 500)) {
    return { kind: 'provider API error', code: code || `HTTP_${status}` }
  }
  return null
}

/**
 * The failure a turn ended with. Only a turn that ended in a provider or network error is an environment fault:
 * a failed attempt that dsh retried and recovered from is a slower run, not a void one (see retryCount).
 */
function failuresOf(event) {
  if (!event || typeof event !== 'object' || event.type !== 'turn/end') return []
  const reason = event.data?.reason
  return reason?.kind === 'error' ? [reason.error] : []
}

/** Provider or network failures dsh retried in this session (llm/retry events). */
export function retryCount(events) {
  return Array.isArray(events) ? events.filter(event => event?.type === 'llm/retry' && classifyFailure(event.data?.failure)).length : 0
}

/**
 * Why this session log is an environment fault, or null. Model problems (malformed tool JSON,
 * context window, a turn that simply did not finish) are not faults.
 */
export function sessionFaultReason(events) {
  if (!Array.isArray(events)) return null
  const hits = []
  const seen = new Set()
  for (const event of events) {
    for (const failure of failuresOf(event)) {
      const hit = classifyFailure(failure)
      if (!hit || seen.has(`${hit.kind}:${hit.code}`)) continue
      seen.add(`${hit.kind}:${hit.code}`)
      const message = typeof failure.message === 'string' && failure.message ? `: ${failure.message}` : ''
      hits.push(`${hit.kind} (${hit.code})${message}`)
    }
  }
  return hits.length ? hits.join('; ') : null
}

/**
 * --resume: an (id, rep) with any envFault false is done. One envFault true is marked voided and
 * rerun. Two env faults are left as they are. Does not mutate `runs`.
 */
export function planResume(runs, tasks) {
  const next = runs.map(run => ({ ...run }))
  const pending = []
  let voided = false
  for (const task of tasks) {
    const records = next.filter(run => run.id === task.id && run.rep === task.rep)
    if (records.some(run => run.envFault === false)) continue
    const faults = records.filter(run => run.envFault === true)
    if (faults.length >= 2) continue
    if (faults.length === 1 && faults[0].voided !== true) {
      faults[0].voided = true
      voided = true
    }
    pending.push(task)
  }
  return { runs: next, pending, voided }
}

/** One runs.json row. `start`/`end` are Dates or ISO strings. New rows are not voided. */
export function buildRun({ name, id, rep, question, sessionId, start, end, ended, envFault, faultReason, retries, problems }) {
  const startDate = start instanceof Date ? start : new Date(start)
  const endDate = end instanceof Date ? end : new Date(end)
  const fault = Boolean(envFault)
  return {
    name,
    id,
    rep,
    question,
    sessionId: sessionId ?? null,
    start: startDate.toISOString(),
    end: endDate.toISOString(),
    seconds: (endDate.getTime() - startDate.getTime()) / 1000,
    ended: Boolean(ended),
    envFault: fault,
    faultReason: fault ? (faultReason ?? null) : null,
    voided: false,
    retries: retries ?? 0,
    problems: Array.isArray(problems) ? [...problems] : [],
  }
}
