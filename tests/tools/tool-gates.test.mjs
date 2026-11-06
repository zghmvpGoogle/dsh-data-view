import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ADMIN, DELEGATE, HIDDEN, SETTLE, SHELL, toolGates, UNLOCKS } from '../../tools/src/tool-gates.ts'

const REPO = join(import.meta.dirname, '../..')

/** A host with these tools: deny masks them for one agent, the returned function lifts that mask. */
function fakeHost(all) {
  const masks = new Map()
  return {
    host: {
      names: agent => all.filter(name => ![...(masks.get(agent) ?? [])].some(mask => mask.has(name))),
      deny: (agent, names) => {
        const mask = new Set(names)
        if (!masks.has(agent)) masks.set(agent, new Set())
        masks.get(agent).add(mask)
        return () => masks.get(agent).delete(mask)
      },
    },
    visible: agent => all.filter(name => ![...(masks.get(agent) ?? [])].some(mask => mask.has(name))),
  }
}

const ALL = ['metric_search', 'answer', 'skill', 'read', 'schedule_create', 'settlement_create', ...HIDDEN, ...SHELL, ...ADMIN, ...SETTLE, ...DELEGATE]

describe('tool gates', () => {
  test('a new conversation sees the analysis tools only', () => {
    const { host, visible } = fakeHost(ALL)
    const gates = toolGates(host)
    const agent = {}
    gates.created(agent)
    assert.deepEqual(visible(agent), ['metric_search', 'answer', 'skill', 'read', 'schedule_create', 'settlement_create'])
  })

  test('publishing a settlement is offered once a draft was made', () => {
    const { host, visible } = fakeHost(ALL)
    const gates = toolGates(host)
    const agent = {}
    gates.created(agent)
    assert.deepEqual(gates.toolRan(agent, 'metric_search'), [])
    assert.equal(visible(agent).includes('settlement_publish'), false)
    assert.deepEqual(gates.toolRan(agent, 'settlement_create'), ['settle'])
    assert.equal(visible(agent).includes('settlement_publish'), true)
    assert.equal(visible(agent).includes('decision_apply'), false, 'only the publish tool')
  })

  test('a skill opens the gates it needs, for its conversation only', () => {
    const { host, visible } = fakeHost(ALL)
    const gates = toolGates(host)
    const one = {}
    const other = {}
    gates.created(one)
    gates.created(other)
    assert.deepEqual(gates.skillLoaded(one, 'decision-feedback'), ['admin'])
    assert.equal(visible(one).includes('decision_propose'), true)
    assert.equal(visible(one).includes('bash'), false)
    assert.equal(visible(other).includes('decision_propose'), false)
    assert.deepEqual(gates.skillLoaded(one, 'scheme-import'), ['shell'], 'admin is open already')
    assert.equal(visible(one).includes('bash'), true)
    assert.equal(HIDDEN.some(name => visible(one).includes(name)), false, 'no skill shows the development tools')
    assert.deepEqual(gates.skillLoaded(one, 'daily-analysis'), [])
  })

  test('subagent stays denied until scheme-build is loaded', () => {
    const { host, visible } = fakeHost(ALL)
    const gates = toolGates(host)
    const agent = {}
    gates.created(agent)
    assert.equal(visible(agent).includes('subagent'), false)
    assert.equal(visible(agent).includes('list_agents'), false)
    assert.deepEqual(gates.skillLoaded(agent, 'decision-feedback'), ['admin'])
    assert.equal(visible(agent).includes('subagent'), false, '其他技能不放开 subagent')
    assert.equal(visible(agent).includes('list_agents'), false)
    assert.deepEqual(gates.skillLoaded(agent, 'scheme-build'), ['delegate'])
    assert.equal(visible(agent).includes('subagent'), true)
    assert.equal(visible(agent).includes('list_agents'), true)
    assert.equal(visible(agent).includes('subagent_fork'), false, '其余开发工具仍不提供')
    const fresh = {}
    gates.created(fresh)
    assert.deepEqual(gates.skillLoaded(fresh, 'scheme-import'), ['admin', 'shell'])
    assert.equal(visible(fresh).includes('subagent'), false)
    assert.deepEqual(gates.skillLoaded(fresh, 'scheme-build'), ['delegate'])
    assert.equal(visible(fresh).includes('subagent'), true)
  })

  test('a profile without some of the tools masks the rest', () => {
    const { host, visible } = fakeHost(['metric_search', 'bash'])
    const gates = toolGates(host)
    const agent = {}
    gates.created(agent)
    assert.deepEqual(visible(agent), ['metric_search'])
    assert.deepEqual(gates.skillLoaded(agent, 'scheme-import'), ['shell'])
  })

  test('every gated tool a skill tells the model to run is open once that skill is loaded', () => {
    const dir = join(REPO, 'skills/assets-answer')
    const gated = { shell: SHELL, admin: ADMIN, settle: SETTLE, delegate: DELEGATE }
    for (const id of readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)) {
      const open = new Set((UNLOCKS[id] ?? []).flatMap(gate => gated[gate]))
      // a line that only forbids a tool (不用 bash、不要 metric_update) does not need it
      const lines = readFileSync(join(dir, id, 'SKILL.md'), 'utf8').split('\n').filter(line => !/不用|不要|不能|不得/.test(line))
      const text = lines.join('\n')
      for (const name of [...SHELL, ...ADMIN, ...SETTLE, ...DELEGATE]) {
        if (!new RegExp(`\`${name}\``).test(text) && !(name === 'bash' && /`(node|npm) /.test(text))) continue
        assert.equal(open.has(name), true, `${id} runs ${name}`)
      }
      for (const name of HIDDEN) assert.equal(new RegExp(`\`${name}\``).test(text), false, `${id} names hidden ${name}`)
    }
  })
})
