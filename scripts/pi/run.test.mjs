import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildInvocation, formatUsage, loadConfig, parseArgs, prepareRunDir, relayKey, reserveFor, summarizeEvents } from './run.mjs'

const config = loadConfig()

describe('roles.json', () => {
  test('every role has a prompt file and models that exist in models.json', () => {
    const ids = new Set(config.models.providers.relay.models.map(m => m.id))
    for (const [name, role] of Object.entries(config.roles.roles)) {
      assert.ok(existsSync(new URL(`./prompts/${name}.md`, import.meta.url)), `prompts/${name}.md`)
      for (const alias of [role.primary, role.alternate]) {
        const m = config.roles.models[alias]
        assert.ok(m, `${name}: ${alias}`)
        assert.ok(ids.has(m.id), m.id)
        if (m.long) assert.ok(ids.has(m.long), m.long)
      }
    }
  })

  test('models.json reads the key from the environment, never a literal', () => {
    assert.equal(config.models.providers.relay.apiKey, '$DEEPSEEK_API_KEY')
  })
})

describe('buildInvocation', () => {
  test('uses the role primary at high thinking with a 128K budget and no context files', () => {
    const inv = buildInvocation(config, { role: 'frontend' })
    assert.equal(inv.alias, 'gemini')
    assert.ok(inv.args.includes('--no-context-files'))
    assert.deepEqual(inv.args.slice(inv.args.indexOf('--thinking'), inv.args.indexOf('--thinking') + 2), ['--thinking', 'high'])
    assert.equal(inv.budget, 128000)
    assert.equal(inv.settings.compaction.reserveTokens, 1000000 - 128000)
    assert.deepEqual(inv.prompts, ['common.md', 'frontend.md'])
  })

  test('--model swaps in the alternate; --long picks the 500K grok variant', () => {
    assert.equal(buildInvocation(config, { role: 'backend', model: 'deepseek' }).modelId, 'auto/deepseek-v4.1-flash')
    const long = buildInvocation(config, { role: 'backend', long: true })
    assert.equal(long.modelId, 'remote-magpie/grok/grok-4.6@500k')
    assert.equal(long.budget, 400000)
    assert.equal(long.settings.compaction.reserveTokens, 100000)
  })

  test('read-only roles restrict tools; judge has none', () => {
    const review = buildInvocation(config, { role: 'review' })
    assert.equal(review.args[review.args.indexOf('--tools') + 1], 'read,grep,find,ls,bash')
    assert.ok(buildInvocation(config, { role: 'judge' }).args.includes('--no-tools'))
    assert.ok(!buildInvocation(config, { role: 'backend' }).args.includes('--tools'))
  })

  test('unknown role or model is an error', () => {
    assert.throws(() => buildInvocation(config, { role: 'pm' }), /未知岗位/)
    assert.throws(() => buildInvocation(config, { role: 'backend', model: 'gpt' }), /未知模型/)
  })
})

test('reserveFor never drops below the pi default', () => {
  assert.equal(reserveFor(128000, 128000), 16384)
})

test('parseArgs splits flags from the task card', () => {
  const o = parseArgs(['backend', '--model', 'deepseek', '--timeout', '10', '修', '一个', 'bug'])
  assert.equal(o.role, 'backend'); assert.equal(o.model, 'deepseek'); assert.equal(o.timeoutMinutes, 10)
  assert.equal(o.task, '修 一个 bug')
})

test('summarizeEvents sums assistant usage and keeps the last text', () => {
  const ev = [
    { type: 'message_end', message: { role: 'user', content: [] } },
    { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '先看' }], usage: { input: 1000, cacheRead: 0, output: 50 } } },
    { type: 'tool_execution_end' },
    { type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: '1. 改了 a' }], usage: { input: 200, cacheRead: 1000, output: 30 }, stopReason: 'stop' } },
  ].map(e => JSON.stringify(e)).join('\n') + '\nnot json\n'
  const s = summarizeEvents(ev)
  assert.equal(s.calls, 2); assert.equal(s.tools, 1)
  assert.equal(s.input, 1200); assert.equal(s.cacheRead, 1000); assert.equal(s.output, 80)
  assert.equal(s.report, '1. 改了 a')
  assert.match(formatUsage(s), /调用 2 次 · 工具 1 次 · 输入 1200/)
})

test('relayKey prefers the environment, then the env file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-key-'))
  try {
    const file = join(dir, 'deepseek.env')
    assert.equal(relayKey({}, file), undefined)
    writeFileSync(file, '# c\nDEEPSEEK_API_KEY="abc"\n')
    assert.equal(relayKey({}, file), 'abc')
    assert.equal(relayKey({ DEEPSEEK_API_KEY: 'mock' }, file), 'abc')
    assert.equal(relayKey({ DEEPSEEK_API_KEY: 'env' }, file), 'env')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('prepareRunDir writes its own agent dir with models and compaction settings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-run-'))
  try {
    const inv = buildInvocation(config, { role: 'docs' })
    const agent = prepareRunDir(inv, dir)
    assert.equal(JSON.parse(readFileSync(join(agent, 'settings.json'), 'utf8')).compaction.reserveTokens, inv.settings.compaction.reserveTokens)
    assert.ok(existsSync(join(agent, 'models.json')))
    assert.ok(existsSync(join(dir, 'sessions')))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
