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

describe('merged cells are cited whole (guide round 1 rule 1)', () => {
  const CITIES = ['上海', '东莞', '中山', '南昌', '太原', '宁波', '岳阳', '长沙', '深圳']

  test('a bare source address is the whole unit, for every city: no citation quotes only part of a merged cell', () => {
    for (const city of CITIES) {
      const { relocator, registry } = relocateAll(city)
      const partial = registry.blocks.filter(b => !/_\d+$/.test(b.id) && norm(b.text) !== norm(relocator.B.byAddress.get(b.unit).text)).map(b => b.id)
      assert.deepEqual(partial, [], city)
    }
  })

  test('the quotes the review found are whole cells now: 3.1 scoring cell, 运营事故 waiver header, ② 考核类型 item, 中山 card cells', () => {
    const sh = relocateAll('上海')
    assert.equal(sh.results.get('b26r2c2').pieces[0].whole, true)
    assert.equal(norm(sh.registry.blocks.find(b => b.id === 'b26r1c2').text), norm(resolve(loadTree('上海'), 'b26r1c2')))
    const waiver = sh.registry.ids.get('b198r0c2')
    assert.equal(waiver.length, 1)
    assert.match(norm(sh.registry.blocks.find(b => b.id === waiver[0]).text), /当日运营事故豁免比例/)
    assert.match(norm(sh.registry.blocks.find(b => b.id === 'b7').text), /不包含测试站点/)
    const tai = relocateAll('太原')
    const item = tai.registry.blocks.find(b => b.id === 'b169i1')
    assert.match(norm(item.text), /^②考核类型/)
    const zs = relocateAll('中山')
    assert.match(norm(zs.registry.blocks.find(b => b.id === 'b101r3c0').text), /卓越值<月累计达成值<=目标值月累计达成值<=卓越值/)
  })

  test('a quote that was itself only a fragment stays a fragment, with an _n suffix from the first piece on', () => {
    const relocator = new Relocator(loadTree('广州'), loadTree('深圳'), names)
    const long = relocator.B.units.find(u => norm(u.text).length > 20)
    const whole = relocator.B.units.find(u => u !== long && norm(u.text).length > 2)
    const results = new Map([
      ['frag', { status: 'fragment', pieces: [{ unit: long.address, text: long.text.slice(0, 8), whole: false }] }],
      ['all', { status: 'exact', pieces: [{ unit: whole.address, text: whole.text, whole: true }] }],
    ])
    const { ids } = registerPieces(results, relocator)
    assert.deepEqual(ids.get('frag'), [`${long.address}_1`])
    assert.deepEqual(ids.get('all'), [whole.address])
  })
})

describe('issue narratives are written from the target scheme (round 3)', () => {
  const transfer = city => {
    const out = mkdtempSync(join(tmpdir(), 'transfer-'))
    try {
      const r = run(city, '--out', out)
      assert.equal(r.status, 0, r.stderr)
      return JSON.parse(readFileSync(join(out, 'library.json'), 'utf8'))
    } finally { rmSync(out, { recursive: true, force: true }) }
  }
  const issueAbout = (lib, text) => lib.validationIssues.find(i => i.original.includes(text) || i.problem.includes(text))

  test('东莞: station-total formula from its own text, #12 says only the pool has 其他项, a warning for the C/D safety lines', () => {
    const lib = transfer('东莞')
    const total = lib.payoutRules.find(r => r.id === 'payout_station_total')
    assert.equal(total.formula, '奖惩总金额=配送完成单量（剔除异常订单）*站点KPI奖惩金额+“极差”站点扣款')
    assert.ok(!('otherItems' in total.params))
    assert.match(lib.payoutRules.find(r => r.id === 'payout_bonus_pool').formula, /\+其他项$/)
    assert.match(issueAbout(lib, '配送完成单量（剔除异常订单、大网订单）').problem, /只有奖金包公式里有未定义的“其他项”/)
    const spread = lib.validationIssues.find(i => i.kind === '数值异常')
    assert.equal(spread.location, '5.5 等级线间距')
    assert.match(spread.problem, /C 级目标线65、安全线35；D 级目标线64、安全线33/)
    assert.deepEqual(spread.source, ['b139r3c1', 'b139r3c2', 'b139r4c1', 'b139r4c2'])
    assert.match(issueAbout(lib, '总得分 = 权重项得分').problem, /5\.5 的等级线在33到85之间（A 级目标线85，D 级安全线33）/)
  })

  test('深圳 has evenly spaced lines: no spacing issue; 广州 → 深圳 keeps both formulas with 其他项', () => {
    const lib = transfer('深圳')
    assert.equal(lib.validationIssues.filter(i => i.kind === '数值异常').length, 0)
    assert.match(lib.payoutRules.find(r => r.id === 'payout_station_total').formula, /\+其他项$/)
    assert.ok('otherItems' in lib.payoutRules.find(r => r.id === 'payout_station_total').params)
  })

  test('宁波 (no 5.6): #20 location and wording, and the metric definition, do not mention the exemption', () => {
    const lib = transfer('宁波')
    const issue = lib.validationIssues.find(i => i.original === '客诉单量/推配送订单')
    assert.equal(issue.location, '6 与 4.4')
    assert.ok(!/极差豁免/.test(`${issue.problem}${issue.draft}${issue.suggestion}`))
    assert.ok(!/极差豁免/.test(lib.metrics.find(m => m.id === 'delivery_complaint_rate').definition))
    assert.ok(!lib.overrides.some(o => o.id === 'override_worst_ratio_exemption'))
  })

  test('岳阳: 湘潭 is on the new-city list, so #17 says so; the list is re-read from the scheme', () => {
    const lib = transfer('岳阳')
    const issue = lib.validationIssues.find(i => i.original.includes('保留有效运力考核'))
    assert.match(issue.problem, /株洲、岳阳、娄底、常德、衡阳、益阳不在新城名单里，湘潭在当前新城名单里/)
    assert.ok(!/株洲、岳阳、娄底、常德、衡阳、益阳、湘潭不在新城名单里/.test(issue.problem))
    assert.ok(lib.entities[0].groupAttributes[0].currentNewCities.includes('湘潭'))
  })

  test('上海: the scope sentence is cited whole and an issue is generated for its exclusion clause', () => {
    const lib = transfer('上海')
    assert.match(lib.sourceBlocks.find(b => b.id === 'b7').text, /不包含测试站点（测试站点考核方案单独制定）/)
    const issue = lib.validationIssues.find(i => i.location === '三、适用区域')
    assert.match(issue.original, /不包含测试站点/)
    assert.deepEqual(issue.source, ['b7'])
    assert.deepEqual(issue.refs, ['grade_monthly', 'payout_bonus_pool'])
  })

  test('B-only cities (南昌): the total-score issue quotes the one line that is filled', () => {
    const lib = transfer('南昌')
    assert.match(issueAbout(lib, '总得分 = 权重项得分').problem, /5\.5 只填了 B 级的等级线（目标线91，安全线77）/)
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
