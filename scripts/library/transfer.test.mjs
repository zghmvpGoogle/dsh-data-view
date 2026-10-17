// Checks for the migration script. Run with: node --test "scripts/library/*.test.mjs"
// (`npm test` only runs tests/, so these do not slow down the library suite.)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildGolden, loadTree, norm, resolve, ROOT } from '../../tests/library/scheme.mjs'
import { formulaDisplay } from './formula-display.mjs'
import { Relocator, registerPieces, sectionLabels } from './relocate.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'transfer.mjs')
const names = [...new Set(Object.values(buildGolden().cities).flatMap(f => [f.city, ...f.applicable.cities]))]
const baseLibrary = JSON.parse(readFileSync(join(ROOT, 'data/library/2026-10/广州/library.json'), 'utf8'))

const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })

/** Relocate every source block of the base library into another city's tree. */
function relocateAll(target) {
  const relocator = new Relocator(loadTree('广州'), loadTree(target), names)
  const results = new Map(baseLibrary.sourceBlocks.map(b => [b.id, relocator.locate(b.id, b.text)]))
  return { relocator, results, registry: registerPieces(results, relocator) }
}

describe('formula-display', () => {
  const nameOf = id => ({ a: '推配送订单', b: '配送超时单量', c: '虚假补时单量', d: '预估单量' })[id]
  test('writes + − × ÷ and brackets by precedence', () => {
    const ref = id => ({ ref: id })
    assert.equal(formulaDisplay({ op: 'div', args: [{ op: 'sub', args: [ref('a'), ref('b'), ref('c')] }, ref('a')] }, nameOf), '(推配送订单 − 配送超时单量 − 虚假补时单量) ÷ 推配送订单')
    assert.equal(formulaDisplay({ op: 'sub', args: [ref('a'), { op: 'add', args: [ref('b'), ref('c')] }] }, nameOf), '推配送订单 − (配送超时单量 + 虚假补时单量)')
    assert.equal(formulaDisplay({ op: 'div', args: [ref('a'), { op: 'div', args: [ref('b'), ref('c')] }] }, nameOf), '推配送订单 ÷ (配送超时单量 ÷ 虚假补时单量)')
    assert.equal(formulaDisplay({ op: 'min', args: [ref('a'), { op: 'mul', args: [ref('d'), { const: 1.05 }] }] }, nameOf), 'min(推配送订单, 预估单量 × 1.05)')
  })
  test('rejects an unknown operator instead of guessing', () => {
    assert.throws(() => formulaDisplay({ op: 'pow', args: [] }, nameOf))
  })
})

describe('relocation', () => {
  test('a tree against itself: every quote is found at its own address', () => {
    const { results } = relocateAll('广州')
    assert.deepEqual([...results].filter(([, r]) => r.status !== 'exact').map(([id]) => id), [])
    for (const [id, r] of results) assert.deepEqual(r.pieces.map(p => p.unit), [id.replace(/_\d+$/, '')])
  })

  test('section labels reproduce the ones the base library wrote', () => {
    const labels = sectionLabels(loadTree('广州'))
    assert.deepEqual(baseLibrary.sourceBlocks.filter(b => labels[b.block] !== b.section).map(b => b.id), [])
  })

  test('广州 → 深圳: shifted blocks, a split paragraph, a merged cell and edited grade lines', () => {
    const { results, registry } = relocateAll('深圳')
    const at = id => results.get(id)
    // Every block after 4.4 moved by one because the parser split the paragraph (4.4 (1)).
    assert.deepEqual(at('b50').pieces.map(p => p.unit), ['b51'])
    assert.equal(at('b45').status, 'split')
    assert.deepEqual(registry.ids.get('b45'), ['b45', 'b46'])
    // Two cells of the 3.1 table became one merged cell.
    assert.equal(at('b26r2c2').pieces[0].unit, 'b26r1c2')
    // Waiver table lost a header row: rows shift up by one.
    assert.deepEqual(at('b198r2c2').pieces.map(p => p.unit), ['b199r1c2'])
    // Grade lines differ: found in place, flagged as changed, never silently kept.
    for (const id of ['b141r1c1', 'b141r1c2', 'b141r4c1', 'b141r4c2']) assert.equal(at(id).status, 'changed')
    assert.match(at('b141r1c1').note, /100.*96/)
    assert.equal(at('b141r1c1').pieces[0].unit, 'b142r1c1')
    // Nothing is lost and nothing is invented.
    assert.deepEqual([...results].filter(([, r]) => r.status === 'unresolved').map(([id]) => id), [])
    const tree = loadTree('深圳')
    for (const block of registry.blocks) assert.ok(norm(resolve(tree, block.id)).includes(norm(block.text)), `${block.id} is not a verbatim excerpt`)
  })

  test('a quote that does not exist in the target is reported, not guessed (广州 → 宁波 has no 5.6)', () => {
    const { results } = relocateAll('宁波')
    assert.equal(results.get('b144').status, 'unresolved')
    assert.equal(results.get('b150').status, 'unresolved')
  })

  test('city names and bracket wording are masked: （广州） matches （深圳）, and 太原 without brackets', () => {
    const relocator = new Relocator(loadTree('广州'), loadTree('太原'), names)
    assert.equal(relocator.key('基础奖励标准*（广州）配送完成单量'), relocator.key('基础奖励标准*太原配送完成单量'))
    assert.equal(relocator.key('适用于：中山、珠海'), relocator.key('适用于：深圳'))
  })
})

describe('command line', () => {
  test('--dry-run lists what needs a human and writes nothing', () => {
    const out = mkdtempSync(join(tmpdir(), 'transfer-'))
    try {
      const r = run('深圳', '--dry-run', '--out', out)
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /需要人工处理/)
      assert.match(r.stdout, /等级线（目标线\/安全线）/)
      assert.equal(existsSync(join(out, 'library.json')), false)
    } finally { rmSync(out, { recursive: true, force: true }) }
  })

  test('writes library.json and a byte-identical tree copy; refuses to overwrite without --force', () => {
    const out = mkdtempSync(join(tmpdir(), 'transfer-'))
    try {
      assert.equal(run('深圳', '--out', out).status, 0)
      assert.ok(readFileSync(join(out, 'source/tree.slim.json')).equals(readFileSync(join(ROOT, 'reference/2026-10/深圳.json'))))
      const library = JSON.parse(readFileSync(join(out, 'library.json'), 'utf8'))
      assert.equal(library.scheme.versionId, 'xiaoxiang_partner_station:深圳:2026-10')
      assert.equal(library.scheme.extractedBy, 'dsa-subagent')
      assert.deepEqual(library.changeLog.map(e => e.origin), ['import'])
      assert.ok(library.validationIssues.every(i => i.status === 'open' && !('resolution' in i)))
      assert.ok([...library.entities, ...library.measures, ...library.metrics, ...library.targets, ...library.scoringRules, ...library.overrides, ...library.gradeRules, ...library.payoutRules].every(o => o.meta.status === 'pending'))
      assert.deepEqual(library.gradeRules[0].lines.map(l => [l.targetLine, l.safetyLine]), [[96, 70], [90, 63], [90, 59], [86, 58]])
      for (const id of ['grade_monthly', 'payout_bonus_pool', 'payout_allocation', 'payout_penalty']) {
        assert.equal([...library.gradeRules, ...library.payoutRules].find(r => r.id === id).machine.weight, 'completed_delivery_orders')
      }
      assert.equal(run('深圳', '--out', out).status, 2)
      assert.equal(run('深圳', '--out', out, '--force').status, 0)
    } finally { rmSync(out, { recursive: true, force: true }) }
  })

  test('records the original PDF (relative path) when the library directory already holds it', () => {
    const out = mkdtempSync(join(tmpdir(), 'transfer-'))
    try {
      mkdirSync(join(out, 'source'))
      writeFileSync(join(out, 'source/深圳_2026年10月合作商站点考核方案.pdf'), '')
      assert.equal(run('深圳', '--out', out).status, 0)
      const { source } = JSON.parse(readFileSync(join(out, 'library.json'), 'utf8')).scheme
      assert.equal(source.file, '深圳_2026年10月合作商站点考核方案.pdf')
      assert.equal(source.pdf, 'source/深圳_2026年10月合作商站点考核方案.pdf')
      assert.equal(source.tree, 'source/tree.slim.json')
    } finally { rmSync(out, { recursive: true, force: true }) }
  })

  test('rejects --write (tests/library/scheme.mjs would rewrite the golden file) and unknown cities', () => {
    assert.equal(run('深圳', '--write').status, 2)
    assert.equal(run('火星', '--dry-run').status, 2)
  })
})
