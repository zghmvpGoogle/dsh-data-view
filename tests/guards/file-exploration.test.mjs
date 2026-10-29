// dsh's file and shell tools may not read the workbench's data directly; the dsa tools read it. The calls below are
// the ones a real model made in the import, reconcile and analysis turns.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkFileExploration } from '../../guards/src/checks.ts'

const refused = (tool, args) => checkFileExploration(tool, args).ok === false

test('读库、官方结果、方案树、映射、数仓的文件调用被拒绝，并指向 dsa 工具', () => {
  assert.ok(refused('bash', { command: 'cd /home/user/dsh-data-view/data/library/2026-10/广州 && node -e \'const L=require("./library.json")\'' }))
  assert.ok(refused('bash', { command: 'ls /home/user/dsh-data-view/data; ls data/official 2>/dev/null' }))
  assert.ok(refused('bash', { command: 'pwd; ls -la; ls data 2>/dev/null' }))
  assert.ok(refused('bash', { command: 'find /tmp -maxdepth 4 -name warehouse.db' }))
  assert.ok(refused('bash', { command: 'sed -n 1,80p tests/library/known-issues.mjs; cat fixtures/synthetic/mappings.json' }))
  assert.ok(refused('glob', { pattern: 'data/**/*' }))
  assert.ok(refused('glob', { pattern: '**/reference/**/*.json' }))
  assert.ok(refused('grep', { pattern: '南沙012站', path: '/home/user/deepseek-harness/packages/dsa/fixtures' }))
  assert.ok(refused('read', { path: 'data/library/index.json' }))
  const { message } = checkFileExploration('glob', { pattern: 'data/official/**' })
  assert.match(message, /reconcile/)
  assert.match(message, /scheme_import/)
})

test('技能写明的命令、和数据无关的调用、dsa 自己的工具照常', () => {
  assert.equal(refused('bash', { command: 'node scripts/library/apply-decisions.mjs 上海 --dry-run' }), false)
  assert.equal(refused('bash', { command: 'cd /home/user/dsh-data-view && node scripts/library/new-month.mjs 2026-11 --dry-run' }), false)
  assert.equal(refused('bash', { command: 'npm test' }), false)
  assert.equal(refused('bash', { command: 'node --test --test-name-pattern=上海 "tests/library/*.test.mjs"' }), false)
  assert.equal(refused('bash', { command: 'date' }), false)
  assert.equal(refused('glob', { pattern: 'src/**/*.ts' }), false)
  assert.equal(refused('metric_get', { name: 'data/library' }), false)
  // The files skills have the model edit are read one at a time; a search over them is still refused.
  assert.equal(refused('read', { path: '/home/user/dsh-data-view/data/library/decisions/2026-10.json' }), false)
  assert.equal(refused('read', { path: 'data/library/mappings.json' }), false)
  assert.ok(refused('bash', { command: 'cat data/library/mappings.json' }))
  // A skill command chained with a read of the data is still a read.
  assert.ok(refused('bash', { command: 'node scripts/library/apply-decisions.mjs 上海 && cat data/library/index.json' }))
})

test('读工作台自己的源码找答案被拒绝，指向 score_compute 总分和 station_diagnose', () => {
  // the calls a real model made for “本月哪些站点是极差” before score_compute had rule 总分
  assert.ok(refused('bash', { command: 'ls /home/user/deepseek-harness/packages/dsa/src 2>/dev/null; ls /home/user/deepseek-harness/packages/dsa 2>/dev/null' }))
  assert.ok(refused('bash', { command: 'cd /home/user/deepseek-harness/packages/dsa && grep -n "grade\\|total" tools/src/compute.ts | head -60' }))
  assert.ok(refused('bash', { command: 'cd /home/user/deepseek-harness/packages/dsa/skills/assets && sed -n 1,80p station-diagnose/SKILL.md' }))
  assert.ok(refused('read', { path: '/home/user/dsh-data-view/engine/src/grade.ts' }))
  const { message } = checkFileExploration('bash', { command: 'cat tools/src/compute.ts' })
  assert.match(message, /score_compute（rule: "总分"）/)
  assert.equal(refused('bash', { command: 'ls src' }), false)
})
