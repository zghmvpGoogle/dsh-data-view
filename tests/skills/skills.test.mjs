// The bundled skills: every SKILL.md parses, is named like its folder, has a Chinese title and the sections a
// working skill needs, and refers only to tools, scripts, files and decision keys that exist.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { loadCandidates, PROVIDER, SKILL_IDS, skillProvider } from '../../skills/src/catalog.ts'
import { parseSkill } from '../../skills/src/parse.ts'
import { REPO } from '../host/temp-library.mjs'

const ASSETS = join(REPO, 'skills/assets')
const TITLES = { 'scheme-import': '方案导入', 'issue-triage': '疑点处理', 'mapping-verify': '映射验证', reconcile: '对账', 'metric-change': '口径变更', 'daily-analysis': '日常分析', 'decision-feedback': '决策反馈', 'monthly-migration': '月度迁移', 'station-diagnose': '站点诊断', 'scheme-build': '读方案建库' }
/** Words that would name a model, written in pieces so this file does not contain them either. */
const MODEL_NAMES = new RegExp(['cl' + 'aude', 'g' + 'pt', 'son' + 'net', 'op' + 'us', 'hai' + 'ku', 'gem' + 'ini', 'lla' + 'ma'].join('|'), 'i')
const read = file => readFileSync(join(REPO, file), 'utf8')
const files = Object.fromEntries(SKILL_IDS.map(id => [id, readFileSync(join(ASSETS, id, 'SKILL.md'), 'utf8')]))

/** Names of every tool the workbench registers: @dsa/tools and the remaining mock tools. */
const TOOLS = new Set([...read('tools/src/index.ts').matchAll(/^\s+name: '([a-z_]+)',$/gm), ...read('mock-tools/src/index.ts').matchAll(/^\s+name: '([a-z_]+)',$/gm)].map(m => m[1]))
const library = JSON.parse(read('data/library/2026-10/广州/library.json'))
const OBJECT_IDS = new Set(['entities', 'measures', 'metrics', 'targets', 'scoringRules', 'overrides', 'gradeRules', 'payoutRules'].flatMap(k => library[k].map(o => o.id)))
const table = JSON.parse(read('data/library/decisions/2026-10.json'))
const DECISION_KEYS = new Set([...table.decisions, ...table.interpretations].map(d => d.key))
/** Hyphenated words that are neither decision keys nor skills: a script, a proposal status. */
const OTHER_WORDS = new Set(['apply-decisions', 'needs-patch'])

const codeSpans = text => [...text.matchAll(/`([^`\n]+)`/g)].map(m => m[1])
/** A path with placeholders resolved to an example that exists. */
const concrete = path => path.replace(/<(?:新|上)?期间>/g, '2026-10').replace(/<城市>/g, '广州').replace(/<哈希>/g, '*').replace(/\*\*/g, '*')

test('正好十个技能，每个都有目录和 SKILL.md', () => {
  assert.deepEqual([...SKILL_IDS].sort(), Object.keys(TITLES).sort())
  assert.deepEqual(readdirSync(ASSETS).sort(), [...SKILL_IDS].sort(), 'no stray folders')
  assert.equal(new Set(SKILL_IDS).size, 10)
})

for (const id of SKILL_IDS) {
  describe(`${id}（${TITLES[id]}）`, () => {
    const raw = files[id]
    const skill = parseSkill(raw, `${id}/SKILL.md`)

    test('解析：name 与目录一致、ASCII kebab-case；description 以中文标题开头', () => {
      assert.equal(skill.name, id)
      assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'dsh requires kebab-case ASCII names, which is also the slash command')
      assert.ok(skill.description.startsWith(`${TITLES[id]}：`), skill.description)
      assert.ok(skill.description.length > 30 && skill.description.length < 300)
      assert.ok(skill.content.startsWith(`# ${TITLES[id]}`))
    })

    test('内容：有步骤、验收，有规则/坑/禁止之一，足够具体', () => {
      assert.match(skill.content, /^## (?:.*步骤.*|先判断.*)$/m, 'steps')
      assert.match(skill.content, /^## 验收$/m)
      assert.match(skill.content, /^## (?:规则|硬性规则.*|容易踩的坑.*|禁止|前提|不要做)$/m)
      assert.ok(skill.content.length > 1200, `only ${skill.content.length} characters`)
      assert.ok(/[一-鿿]/.test(skill.content))
    })

    test('没有任何模型名称', () => {
      assert.doesNotMatch(raw, MODEL_NAMES)
    })

    test('引用的工具都存在', () => {
      const mentioned = codeSpans(skill.content).filter(t => /^[a-z]+(?:_[a-z]+)+$/.test(t))
      for (const token of mentioned) assert.ok(TOOLS.has(token) || OBJECT_IDS.has(token), `\`${token}\` is neither a registered tool nor a library object`)
    })

    test('引用的脚本、文件和目录都存在；命令的参数写在脚本里', () => {
      for (const span of codeSpans(skill.content)) {
        const command = /^node (\S+\.mjs)(.*)$/.exec(span)
        if (command) {
          assert.ok(existsSync(join(REPO, command[1])), `${command[1]} does not exist`)
          for (const flag of command[2].match(/--[a-z-]+/g) ?? []) if (flag !== '--write') assert.ok(read(command[1]).includes(flag), `${flag} is not handled by ${command[1]}`)
          if (command[2].includes('--write')) assert.ok(read(command[1]).includes('--write'))
          continue
        }
        if (!/^(?:data|tests|scripts|reference|docs|engine|tools|guards|skills)\//.test(span)) continue
        const path = concrete(span.split(/\s/)[0])
        // a wildcard stands for a name that only exists after the step has run: the directory it sits in must exist
        const target = path.includes('*') ? path.slice(0, path.indexOf('*')).replace(/[^/]*$/, '') : path
        assert.ok(existsSync(join(REPO, target)), `${span} -> ${target} does not exist`)
      }
    })

    test('引用的决策 key 都在决策表里', () => {
      const keys = codeSpans(skill.content).filter(t => /^[a-z0-9.]+(?:-[a-z0-9.]+)+$/.test(t) && !t.startsWith('dsa-') && !OTHER_WORDS.has(t) && !SKILL_IDS.includes(t))
      for (const key of keys) assert.ok(DECISION_KEYS.has(key), `\`${key}\` is not a decision or interpretation key`)
    })

    test('提到的其他技能都叫得出名字', () => {
      for (const [, title] of skill.content.matchAll(/“([^”]{2,6})”技能/g)) assert.ok(Object.values(TITLES).includes(title), `“${title}”技能 does not exist`)
    })
  })
}

describe('提供给 dsh 的目录', () => {
  const candidates = loadCandidates(ASSETS, 600)

  test('十个候选，用户和模型都能调用，来源 bundled，名字是斜杠命令', () => {
    assert.deepEqual(candidates.map(c => c.name), [...SKILL_IDS])
    for (const c of candidates) {
      assert.deepEqual(c.invocation, { modelInvocable: true, userInvocable: true })
      assert.equal(c.provider, PROVIDER)
      assert.equal(c.source, 'bundled')
      assert.equal(c.rank, 600)
      assert.equal(c.resourceBase.kind, 'directory')
      assert.ok(existsSync(c.locator))
    }
  })

  test('provider.get 返回去掉 frontmatter 的正文', async () => {
    const provider = skillProvider(candidates)
    assert.equal(provider.name, PROVIDER)
    assert.equal((await provider.list({})).length, 10)
    const skill = await provider.get(candidates[0], {})
    assert.equal(skill.name, 'scheme-import')
    assert.ok(skill.content.startsWith('# 方案导入'))
    assert.ok(!skill.content.includes('description:'))
    assert.equal('rank' in skill, false)
    assert.equal('locator' in skill, false)
  })

  test('格式错误的技能文件会被拒绝', () => {
    assert.throws(() => parseSkill('# no frontmatter', 'x'), /no frontmatter/)
    assert.throws(() => parseSkill('---\nname: 方案导入\ndescription: x\n---\nbody', 'x'), /kebab-case ASCII/)
    assert.throws(() => parseSkill('---\nname: a-b\n---\nbody', 'x'), /no description/)
  })
})
