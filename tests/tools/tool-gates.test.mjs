import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ADMIN, HIDDEN, SHELL, toolGates, UNLOCKS } from '../../tools/src/tool-gates.ts'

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

const ALL = ['metric_search', 'answer', 'skill', 'read', 'schedule_create', ...HIDDEN, ...SHELL, ...ADMIN]

describe('tool gates', () => {
  test('a new conversation sees the analysis tools only', () => {
    const { host, visible } = fakeHost(ALL)
    const gates = toolGates(host)
    const agent = {}
    gates.created(agent)
    assert.deepEqual(visible(agent), ['metric_search', 'answer', 'skill', 'read', 'schedule_create'])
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
    const gated = { shell: SHELL, admin: ADMIN }
    for (const id of readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)) {
      const open = new Set((UNLOCKS[id] ?? []).flatMap(gate => gated[gate]))
      // a line that only forbids a tool (不用 bash、不要 metric_update) does not need it
      const lines = readFileSync(join(dir, id, 'SKILL.md'), 'utf8').split('\n').filter(line => !/不用|不要|不能|不得/.test(line))
      const text = lines.join('\n')
      for (const name of [...SHELL, ...ADMIN]) {
        if (!new RegExp(`\`${name}\``).test(text) && !(name === 'bash' && /`(node|npm) /.test(text))) continue
        assert.equal(open.has(name), true, `${id} runs ${name}`)
      }
      for (const name of HIDDEN) assert.equal(new RegExp(`\`${name}\``).test(text), false, `${id} names hidden ${name}`)
    }
  })
})
