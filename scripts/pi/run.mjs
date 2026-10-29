#!/usr/bin/env node
// Run pi for one role through the dsh relay: picks the role's model, appends the role's fixed rules,
// caps context and time, keeps the session in a run directory and prints only the final report plus
// one token line. Rules: docs/pi-assistant.md.
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const USAGE = '用法：node scripts/pi/run.mjs <岗位> [--model grok|gemini|deepseek] [--long] [--timeout <分钟>] [--cwd <目录>] [--dry-run] <任务卡文本 | @任务卡文件>'

export function loadConfig(dir = HERE) {
  return {
    roles: JSON.parse(readFileSync(join(dir, 'roles.json'), 'utf8')),
    models: JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8')),
  }
}

export function parseArgs(argv) {
  const opts = { long: false, dryRun: false }
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--model') opts.model = argv[++i]
    else if (a === '--long') opts.long = true
    else if (a === '--timeout') opts.timeoutMinutes = Number(argv[++i])
    else if (a === '--cwd') opts.cwd = argv[++i]
    else if (a === '--run-dir') opts.runDir = argv[++i]
    else if (a === '--dry-run') opts.dryRun = true
    else rest.push(a)
  }
  opts.role = rest[0]
  opts.task = rest.slice(1).join(' ')
  return opts
}

/** Compaction starts when context passes `window - reserve`, so reserve = window - budget keeps the run near budget. */
export function reserveFor(contextWindow, budget) {
  return Math.max(16384, contextWindow - budget)
}

/** Resolve role + options into the model, settings and pi argv. Pure: no files, no env. */
export function buildInvocation(config, opts) {
  const role = config.roles.roles[opts.role]
  if (!role) throw new Error(`未知岗位：${opts.role}（可选：${Object.keys(config.roles.roles).join('、')}）`)
  const alias = opts.model ?? role.primary
  const entry = config.roles.models[alias]
  if (!entry) throw new Error(`未知模型：${alias}（可选：${Object.keys(config.roles.models).join('、')}）`)
  const id = opts.long && entry.long ? entry.long : entry.id
  const relay = config.models.providers.relay
  const model = relay.models.find(m => m.id === id)
  if (!model) throw new Error(`models.json 里没有 ${id}`)
  const d = config.roles.defaults
  const budget = Math.min(model.contextWindow, opts.long ? d.longBudgetTokens : d.budgetTokens)
  const args = ['-p', '--mode', 'json', '--no-context-files', '--no-mcp',
    '--model', `relay/${id}`, '--thinking', d.thinking]
  if (role.tools === 'none') args.push('--no-tools')
  else if (role.tools !== 'all') args.push('--tools', role.tools)
  return {
    role: opts.role, label: role.label, alias, modelId: id, budget,
    timeoutMinutes: opts.timeoutMinutes ?? d.timeoutMinutes,
    settings: { compaction: { reserveTokens: reserveFor(model.contextWindow, budget) } },
    args,
    prompts: ['common.md', `${opts.role}.md`],
  }
}

/** Sum assistant usage over a pi --mode json event stream and keep the final report. */
export function summarizeEvents(text) {
  const sum = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, tools: 0 }
  let last
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue
    let e
    try { e = JSON.parse(line) } catch { continue }
    if (e.type === 'tool_execution_end') sum.tools++
    if (e.type !== 'message_end' || e.message?.role !== 'assistant') continue
    const u = e.message.usage ?? {}
    sum.calls++
    for (const k of ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning']) sum[k] += u[k] ?? 0
    last = e.message
  }
  const report = (last?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n').trim()
  return { ...sum, report, stopReason: last?.stopReason, error: last?.errorMessage }
}

export function formatUsage(s) {
  const k = n => n >= 10000 ? `${(n / 1000).toFixed(0)}K` : String(n)
  return `调用 ${s.calls} 次 · 工具 ${s.tools} 次 · 输入 ${k(s.input)} · 缓存命中 ${k(s.cacheRead)} · 输出 ${k(s.output)}`
}

/** Relay key: $DEEPSEEK_API_KEY, else the git-ignored scripts/dsh/deepseek.env. */
export function relayKey(env = process.env, file = join(REPO, 'scripts/dsh/deepseek.env')) {
  if (env.DEEPSEEK_API_KEY && env.DEEPSEEK_API_KEY !== 'mock') return env.DEEPSEEK_API_KEY
  if (!existsSync(file)) return undefined
  const m = readFileSync(file, 'utf8').match(/^\s*DEEPSEEK_API_KEY\s*=\s*['"]?([^'"\s]+)/m)
  return m?.[1]
}

/** Lay out a run directory: its own pi agent dir (models + compaction settings), session dir and logs. */
export function prepareRunDir(inv, runDir, dir = HERE) {
  const agent = join(runDir, 'agent')
  mkdirSync(join(runDir, 'sessions'), { recursive: true })
  mkdirSync(agent, { recursive: true })
  writeFileSync(join(agent, 'models.json'), readFileSync(join(dir, 'models.json')))
  writeFileSync(join(agent, 'settings.json'), JSON.stringify(inv.settings, null, 2) + '\n')
  return agent
}

function defaultRunDir(role) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')
  return join(process.env.DSA_PI_RUNS || join(homedir(), '.cache/dsa-pi'), `${stamp}-${role}`)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.role || !opts.task) { console.error(USAGE); process.exit(2) }
  const task = opts.task.startsWith('@') ? readFileSync(opts.task.slice(1), 'utf8') : opts.task
  const config = loadConfig()
  let inv
  try { inv = buildInvocation(config, opts) } catch (e) { console.error(e.message); process.exit(2) }
  const runDir = resolve(opts.runDir ?? defaultRunDir(opts.role))
  const agent = prepareRunDir(inv, runDir)
  const args = [...inv.args, '--session-dir', join(runDir, 'sessions')]
  for (const p of inv.prompts) args.push('--append-system-prompt', join(HERE, 'prompts', p))
  args.push(task)
  console.log(`${inv.label} · ${inv.alias}（${inv.modelId}）· 上下文 ${inv.budget / 1000}K · 限时 ${inv.timeoutMinutes} 分钟 · ${runDir}`)
  if (opts.dryRun) { writeFileSync(join(runDir, 'argv.json'), JSON.stringify(args, null, 2)); return }
  const key = relayKey()
  if (!key) { console.error('pi: 没有中转 Key：设置 DEEPSEEK_API_KEY 或写 scripts/dsh/deepseek.env'); process.exit(2) }
  const out = openSync(join(runDir, 'events.jsonl'), 'w')
  const err = openSync(join(runDir, 'stderr.txt'), 'w')
  const started = Date.now()
  // stdin closed: pi -p waits on a non-tty stdin and would hang.
  const child = spawn('pi', args, {
    cwd: opts.cwd ? resolve(opts.cwd) : process.cwd(),
    env: { ...process.env, PI_CODING_AGENT_DIR: agent, DEEPSEEK_API_KEY: key },
    stdio: ['ignore', out, err],
  })
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, inv.timeoutMinutes * 60_000)
  const code = await new Promise(r => child.on('close', c => r(c ?? 1)))
  clearTimeout(timer)
  closeSync(out); closeSync(err)
  const s = summarizeEvents(readFileSync(join(runDir, 'events.jsonl'), 'utf8'))
  const minutes = Math.round((Date.now() - started) / 6000) / 10
  writeFileSync(join(runDir, 'summary.json'), JSON.stringify({ ...inv, runDir, minutes, code, timedOut, ...s }, null, 2) + '\n')
  console.log(s.report || '（没有汇报）')
  console.log(`\n—— ${formatUsage(s)} · 用时 ${minutes} 分钟${timedOut ? ' · 超时被停止' : ''}${s.error ? ` · 错误：${s.error}` : ''}`)
  if (code !== 0 || timedOut || s.stopReason === 'error') {
    const tail = readFileSync(join(runDir, 'stderr.txt'), 'utf8').slice(-600)
    if (tail.trim()) console.error(tail)
    process.exit(1)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
