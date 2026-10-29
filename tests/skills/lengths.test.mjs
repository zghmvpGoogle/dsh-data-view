// The answer reply mode (DSA_REPLY=answer, docs/review-2026-10-29.md §6.1 and plan 1.4): its persona, its skills and
// the answer tool description stay short, so the model reads what it has to do instead of pages of checking rules;
// they name only tools the answer mode registers.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ANSWER_DESCRIPTION } from '../../tools/src/answer/description.ts'
import { loadCandidates, SKILL_IDS } from '../../skills/src/catalog.ts'
import { parseSkill } from '../../skills/src/parse.ts'
import { REPO } from '../host/temp-library.mjs'

const OVERLAY = join(REPO, 'skills/assets-answer')
const chars = text => [...text].length
const persona = readFileSync(join(OVERLAY, 'persona.md'), 'utf8')
const overlaid = readdirSync(OVERLAY).filter(name => existsSync(join(OVERLAY, name, 'SKILL.md')))

/** Tool names registered in the answer mode: every entry of tools/src/index.ts but the render-only ones. */
function answerTools() {
  const source = readFileSync(join(REPO, 'tools/src/index.ts'), 'utf8')
  const entries = [...source.matchAll(/^ {4}name: '([a-z_]+)',\n(?: {4}mode: '(render|answer)',\n)?/gm)]
  return { all: new Set(entries.map(m => m[1])), answer: new Set(entries.filter(m => m[2] !== 'render').map(m => m[1])) }
}
const { all: ALL, answer: TOOLS } = answerTools()
const toolWords = text => [...new Set([...text.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)].map(m => m[1]))]

describe('answer 模式的字数上限', () => {
  test('人设不超过 3000 字', () => {
    assert.ok(chars(persona) <= 3000, `${chars(persona)} 字`)
  })

  test('answer 工具描述不超过 1000 字', () => {
    assert.ok(chars(ANSWER_DESCRIPTION) <= 1000, `${chars(ANSWER_DESCRIPTION)} 字`)
  })

  for (const id of overlaid) {
    test(`技能 ${id} 不超过 4000 字`, () => {
      const raw = readFileSync(join(OVERLAY, id, 'SKILL.md'), 'utf8')
      assert.ok(chars(raw) <= 4000, `${chars(raw)} 字`)
    })
  }
})

describe('answer 模式只提它有的工具', () => {
  test('answer 与 metric_query 只在 answer 模式注册，render 只在 render 模式注册', () => {
    assert.ok(TOOLS.has('answer') && TOOLS.has('metric_query'))
    assert.ok(!TOOLS.has('render'))
  })

  test('人设里的工具名都已注册，不提 render', () => {
    for (const word of toolWords(persona)) assert.ok(TOOLS.has(word), `人设提到未注册的工具 ${word}`)
    assert.doesNotMatch(persona, /\brender\b/)
  })

  for (const id of overlaid) {
    test(`技能 ${id}：名字与目录一致，工具名都已注册，不提 render`, () => {
      const raw = readFileSync(join(OVERLAY, id, 'SKILL.md'), 'utf8')
      assert.equal(parseSkill(raw, `${id}/SKILL.md`).name, id)
      for (const word of toolWords(raw).filter(w => ALL.has(w))) assert.ok(TOOLS.has(word), `技能提到 answer 模式没有的工具 ${word}`)
      assert.doesNotMatch(raw, /\brender\b/)
    })
  }

  test('每个技能都有 answer 版本：answer 模式加载的技能里没有一份提到 render', () => {
    assert.deepEqual([...overlaid].sort(), [...SKILL_IDS].sort())
    for (const c of loadCandidates(join(REPO, 'skills/assets'), 0, OVERLAY)) assert.doesNotMatch(readFileSync(c.locator, 'utf8'), /\brender\b/, c.name)
  })

  for (const id of overlaid) {
    test(`技能 ${id} 的结构：描述以中文标题开头，有标题、步骤、验收和一节规则`, () => {
      const { description, content } = parseSkill(readFileSync(join(OVERLAY, id, 'SKILL.md'), 'utf8'), `${id}/SKILL.md`)
      const title = /^# (\S+)/.exec(content)?.[1]
      assert.ok(title, '正文以“# 标题”开头')
      assert.ok(description.startsWith(`${title}：`), `描述以「${title}：」开头`)
      const sections = [...content.matchAll(/^## (\S+)/gm)].map(m => m[1])
      for (const name of ['步骤', '验收']) assert.ok(sections.includes(name), `缺“## ${name}”`)
      assert.ok(sections.some(name => ['规则', '容易踩的坑', '禁止', '前提'].includes(name)), `缺规则类小节：${sections.join('、')}`)
    })
  }

  test('覆盖目录里只有已知技能，加载时替换同名技能', () => {
    for (const id of overlaid) assert.ok(SKILL_IDS.includes(id), id)
    const candidates = loadCandidates(join(REPO, 'skills/assets'), 0, OVERLAY)
    for (const c of candidates) assert.equal(c.locator.startsWith(OVERLAY), overlaid.includes(c.name), c.name)
  })
})
