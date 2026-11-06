// Checks C1–C6 and synthetic input (docs/scheme-build.md section 4).
// The Guangzhou spec is a known-executable calculation; C2/C3/C6 may still report findings.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { checkSpec, syntheticInput } from '../../engine/src/spec/checks.ts'

const spec = JSON.parse(readFileSync(new URL('../../data/library/2026-10/广州/assessment.json', import.meta.url), 'utf8'))
const tree = JSON.parse(readFileSync(new URL('../../reference/2026-10/广州.json', import.meta.url), 'utf8'))

function byCheck(errors, check) {
  return errors.filter((item) => item.check === check)
}

function assertShape(errors) {
  for (const item of errors) {
    assert.ok(['C1', 'C2', 'C3', 'C4', 'C5', 'C6'].includes(item.check))
    assert.equal(typeof item.path, 'string')
    assert.match(item.message, /\p{Script=Han}/u)
    assert.match(item.hint, /\p{Script=Han}/u)
  }
  for (const check of ['C1', 'C2', 'C3', 'C4', 'C5', 'C6']) {
    const list = byCheck(errors, check)
    assert.ok(list.length <= 51, `${check} 超过 50 条加汇总`)
    const summaries = list.filter((item) => item.message.includes('未列出'))
    assert.ok(summaries.length <= 1)
    if (summaries.length === 1) {
      assert.equal(list.at(-1), summaries[0])
      assert.equal(list.length, 51)
    }
  }
}

function meta(source = ['b0']) {
  return { source, confidence: 1, status: 'confirmed' }
}

function treeOf(blocks) {
  return { schemeIdentity: { title: 't', city: 't', period: '2000-01' }, blocks }
}

function mini() {
  return {
    format: 'dsa-assessment/1',
    scheme: {
      versionId: 'v', label: 't', title: 't', city: 't', period: '2000-01',
      range: { from: '2000-01-01', to: '2000-01-03' },
      scope: { entity: 'e', values: [] },
      source: { tree: 't', sha256: '0' },
    },
    outline: { items: [{ name: '总', method: '恒为 1', source: ['b0'] }], exceptions: [], total: { method: '合计', source: [] } },
    sourceBlocks: [],
    entity: { id: 'e', name: 'e', attributes: [], meta: meta([]) },
    inputs: { measures: [], params: [], facts: [] },
    scales: [],
    nodes: [{ id: '总', name: '总', over: 'entity', expr: '1', meta: meta([]) }],
    roles: { total: '总', items: [] },
    validationIssues: [],
    testCases: [],
    notInvolved: [],
    changeLog: [],
  }
}

describe('广州 2026-10', () => {
  test('C1、C4、C5 为 0；C2、C3、C6 如实列出', () => {
    const errors = checkSpec(spec, tree)
    assertShape(errors)
    assert.equal(byCheck(errors, 'C1').length, 0)
    assert.equal(byCheck(errors, 'C4').length, 0)
    assert.equal(byCheck(errors, 'C5').length, 0)
    for (const check of ['C2', 'C3', 'C6']) {
      const list = byCheck(errors, check)
      console.log(`${check} ${list.length}`)
      for (const item of list.slice(0, 5)) console.log(`  ${item.path} ${item.message}`)
    }
  })

  test('故意改坏后，每一类核对都指到对应字段', () => {
    const broken = structuredClone(spec)
    const used = new Set(broken.testCases.map((row) => row.node))
    const free = broken.nodes
      .map((node, index) => index)
      .filter((index) => !used.has(broken.nodes[index].id) && /^[\p{L}_][\p{L}\p{N}_]*$/u.test(broken.nodes[index].id))
    assert.ok(free.filter((index) => index !== 0).length >= 5, '需要 5 个没有用例的节点')
    const [iSyntax, iName, iArity, iCycleA, iCycleB] = free.filter((index) => index !== 0)

    broken.nodes[0].meta.source.push('b99999')
    const addressPath = `nodes[0].meta.source[${broken.nodes[0].meta.source.length - 1}]`

    const quote = broken.sourceBlocks.find((block) => block.id !== 'b7')
    quote.text += '字'
    const quoteId = quote.id

    broken.nodes[0].expr = `(${broken.nodes[0].expr}) + 54321.25`
    broken.nodes[iSyntax].expr = '1 +'
    broken.nodes[iName].expr = '没有声明的名字xyz'
    broken.nodes[iArity].expr = 'min(1)'
    const idA = broken.nodes[iCycleA].id
    const idB = broken.nodes[iCycleB].id
    broken.nodes[iCycleA].expr = idB
    broken.nodes[iCycleB].expr = idA
    broken.roles.total = '没有的节点'

    const caseIndex = broken.testCases.findIndex((row) => !free.slice(0, 6).includes(broken.nodes.findIndex((node) => node.id === row.node)))
    assert.ok(caseIndex >= 0)
    const previous = broken.testCases[caseIndex].expected
    broken.testCases[caseIndex].expected = typeof previous === 'number' ? previous + 100000 : '完全不对的期望'

    const weighted = broken.outline.items.findIndex((item) => typeof item.weight === 'number')
    assert.ok(weighted >= 0)
    broken.outline.items[weighted].weight = 54321

    stripAddress(broken, 'b7')
    const quoteIndex = broken.sourceBlocks.findIndex((block) => block.id === quoteId)

    const errors = checkSpec(broken, tree)
    assertShape(errors)
    const has = (check, path, pattern) => errors.some((item) => item.check === check && item.path === path && (!pattern || pattern.test(item.message)))
    assert.ok(has('C1', addressPath), addressPath)
    assert.ok(has('C1', `sourceBlocks[${quoteIndex}].text`), quoteId)
    assert.ok(has('C2', 'nodes[0].expr', /54321\.25/))
    assert.ok(errors.some((item) => item.check === 'C3' && item.path === 'notInvolved' && item.message.includes('b7')))
    assert.ok(has('C4', `nodes[${iSyntax}].expr`, /不能解析/))
    assert.equal(errors.some((item) => item.check === 'C4' && item.path === `nodes[${iSyntax}].expr` && item.message.includes('参数个数')), false)
    assert.ok(has('C4', `nodes[${iName}].expr`, /没有声明的名字xyz/))
    assert.ok(has('C4', `nodes[${iArity}].expr`, /参数个数/))
    const cycle = errors.find((item) => item.check === 'C4' && item.message.includes('循环') && item.message.includes(idA) && item.message.includes(idB))
    assert.ok(cycle)
    assert.ok(cycle.path === `nodes[${iCycleA}].expr` || cycle.path === `nodes[${iCycleB}].expr`)
    assert.ok(has('C4', 'roles.total', /没有的节点/))
    assert.ok(has('C5', `testCases[${caseIndex}].expected`))
    assert.ok(has('C6', `outline.items[${weighted}].weight`, /54321/))
  })

  test('sections 只跑表格里对应的核对', () => {
    const partial = structuredClone(spec)
    partial.nodes[0].expr = '1 +'
    partial.roles.total = '没有的节点'
    partial.outline.items[0].source.push('b99999')
    const sourceIndex = partial.outline.items[0].source.length - 1

    const nodesOnly = checkSpec(partial, tree, { sections: ['nodes'] })
    assert.ok(nodesOnly.some((item) => item.check === 'C4' && item.path === 'nodes[0].expr'))
    assert.equal(nodesOnly.some((item) => item.check === 'C3' || item.check === 'C5' || item.check === 'C6'), false)
    assert.equal(nodesOnly.some((item) => item.path === 'roles.total'), false)
    assert.equal(nodesOnly.some((item) => item.path.startsWith('outline.')), false)

    const rolesOnly = checkSpec(partial, tree, { sections: ['roles'] })
    assert.ok(rolesOnly.some((item) => item.check === 'C4' && item.path === 'roles.total'))
    assert.equal(rolesOnly.some((item) => item.path === 'nodes[0].expr'), false)

    const outlineOnly = checkSpec(partial, tree, { sections: ['outline'] })
    assert.ok(outlineOnly.some((item) => item.check === 'C1' && item.path === `outline.items[0].source[${sourceIndex}]`))
    assert.equal(outlineOnly.some((item) => item.check !== 'C1'), false)

    assert.deepEqual(checkSpec(partial, tree, { sections: [] }), [])
  })
})

describe('小型计算说明', () => {
  test('同类错误超过 50 条时只留前 50 条和一条汇总', () => {
    const blocks = Array.from({ length: 60 }, (_, index) => ({ kind: 'paragraph', text: `段落${index}` }))
    const errors = checkSpec(mini(), treeOf(blocks))
    const c3 = byCheck(errors, 'C3')
    assert.equal(c3.length, 51)
    // 大纲引用 b0 不算覆盖：只写进大纲的原文没有落到计算里
    assert.match(c3[50].message, /还有 10 条未列出/)
    assert.match(c3[50].message, /共 60 条/)
    assert.equal(byCheck(errors, 'C5').length, 0)
  })

  test('标题和目录不要求覆盖，整表地址盖住单元格，空理由不算', () => {
    const blocks = [
      { kind: 'heading', level: 1, text: '目录' },
      { kind: 'list', items: [{ text: '甲' }, { text: '乙' }] },
      { kind: 'heading', level: 1, text: '正文' },
      { kind: 'paragraph', text: '要引用' },
      { kind: 'table', rows: 1, cols: 1, cells: [{ r: 0, c: 0, text: '格' }] },
    ]
    const sample = mini()
    let errors = checkSpec(sample, treeOf(blocks))
    const mentioned = byCheck(errors, 'C3').map((item) => item.message).join('\n')
    assert.match(mentioned, /b3/)
    assert.match(mentioned, /b4r0c0/)
    assert.doesNotMatch(mentioned, /b1i0/)
    assert.doesNotMatch(mentioned, /b1i1/)
    assert.doesNotMatch(mentioned, /b2/)

    sample.nodes[0].meta.source = ['b4']
    sample.notInvolved = [{ source: 'b3', reason: '不参与' }]
    errors = checkSpec(sample, treeOf(blocks))
    assert.equal(byCheck(errors, 'C3').length, 0)

    sample.notInvolved = [{ source: 'b3', reason: '   ' }]
    errors = checkSpec(sample, treeOf(blocks))
    assert.ok(byCheck(errors, 'C3').some((item) => item.path === 'notInvolved[0].reason'))
    assert.ok(byCheck(errors, 'C3').some((item) => item.message.includes('b3')))
  })

  test('引文：整段必须一致，片段必须是子串；数字按百分数、千分位、全角归一', () => {
    const sample = mini()
    sample.nodes[0].expr = '88% + 1234 + -0.5%'
    sample.nodes[0].meta.source = ['b0', 'b1', 'b2']
    sample.sourceBlocks = [
      { id: 'b0', block: 0, cell: null, section: null, text: '８８％' },
      { id: 'b1', block: 1, cell: null, section: null, text: '1，234' },
      { id: 'b2', block: 2, cell: null, section: null, text: '-0.5%' },
    ]
    const blocks = [
      { kind: 'paragraph', text: '８８％' },
      { kind: 'paragraph', text: '1，234' },
      { kind: 'paragraph', text: '-0.5%' },
    ]
    const errors = checkSpec(sample, treeOf(blocks), { sections: ['nodes', 'sourceBlocks'] })
    assert.equal(byCheck(errors, 'C1').length, 0)
    assert.equal(byCheck(errors, 'C2').length, 0)

    sample.sourceBlocks[0].text = '８８'
    const partial = checkSpec(sample, treeOf(blocks), { sections: ['sourceBlocks'] })
    assert.ok(partial.some((item) => item.check === 'C1' && item.path === 'sourceBlocks[0].text'))

    sample.sourceBlocks[0] = { id: 'b0_1', block: 0, cell: null, section: null, text: '８８' }
    const fragment = checkSpec(sample, treeOf(blocks), { sections: ['sourceBlocks'] })
    assert.equal(byCheck(fragment, 'C1').length, 0)

    sample.nodes[0].expr = '-0.5%'
    sample.nodes[0].meta.source = ['b2']
    const positiveOnly = treeOf([{ kind: 'paragraph', text: '0.5%' }, { kind: 'paragraph', text: '0.5%' }, { kind: 'paragraph', text: '0.5%' }])
    // the sign is in the words (下调、扣分), so only the size is compared; 0.5PP counts as 0.5%
    assert.equal(byCheck(checkSpec(sample, positiveOnly, { sections: ['nodes'] }), 'C2').length, 0)
    const points = treeOf([{ kind: 'paragraph', text: '下调0.5PP' }, { kind: 'paragraph', text: 'x' }, { kind: 'paragraph', text: '下调0.5PP' }])
    assert.equal(byCheck(checkSpec(sample, points, { sections: ['nodes'] }), 'C2').length, 0)
    sample.nodes[0].expr = '0.7%'
    assert.ok(checkSpec(sample, points, { sections: ['nodes'] }).some((item) => item.check === 'C2' && item.path === 'nodes[0].expr'))
  })

  test('0、1、100 和用例里的数字不用在原文里找到', () => {
    const sample = mini()
    sample.nodes[0].expr = '0 + 1 + 100 + 3 + 8'
    sample.nodes[0].meta.source = ['b0']
    sample.testCases = [{ id: 'tc', node: '总', inputs: { 总: 3 }, expected: 3, meta: meta(['b0']) }]
    const blocks = [{ kind: 'paragraph', text: '无关' }]
    const errors = checkSpec(sample, treeOf(blocks), { sections: ['nodes'] })
    const c2 = byCheck(errors, 'C2')
    assert.deepEqual(c2.map((item) => item.message), ['表达式里的数字 8 在该节点引用的原文里找不到'])
    assert.equal(c2[0].path, 'nodes[0].expr')

    sample.nodes = [{ id: '总', name: '总', over: 'entity', expr: '1', meta: meta([]) }]
    sample.inputs.params = [{ id: 'p', name: 'p', origin: 'scheme', value: { by: '颜色', map: { 甲: 100, 乙: 7 } }, meta: meta(['b0']) }]
    const params = checkSpec(sample, treeOf(blocks), { sections: ['inputs'] })
    const paramErrors = byCheck(params, 'C2')
    assert.equal(paramErrors.length, 1)
    assert.equal(paramErrors[0].path, 'inputs.params[0].value.map.乙')
    assert.match(paramErrors[0].message, /7/)
  })

  test('分组函数不能写在 day 节点里；编号不能重复', () => {
    const sample = mini()
    sample.nodes = [
      { id: '总', name: '总', over: 'day', expr: 'group_sum(1)', meta: meta([]) },
      { id: '总', name: '另一个', over: 'entity', expr: '1', meta: meta([]) },
    ]
    const errors = checkSpec(sample, treeOf([]), { sections: ['nodes'] })
    assert.ok(errors.some((item) => item.check === 'C4' && item.path === 'nodes[0].expr' && item.message.includes('group_sum')))
    assert.ok(errors.some((item) => item.check === 'C4' && item.path === 'nodes[1].id' && item.message.includes('重复')))
  })

  test('syntheticInput 同 seed 相同，逐日之和等于月值，属性按 values 轮流', () => {
    const sample = mini()
    sample.entity.attributes = [{ id: '颜色', values: ['红', '绿', '蓝'], meta: meta([]) }]
    sample.inputs = {
      measures: [
        { id: '月', name: '月', unit: '', definition: '', grain: 'month', meta: meta([]) },
        { id: '日', name: '日', unit: '', definition: '', grain: 'day', monthly: 'sum', previous: true, meta: meta([]) },
      ],
      params: [
        { id: '全', name: '全', origin: 'issued', per: 'all', meta: meta([]) },
        { id: '个', name: '个', origin: 'issued', per: 'entity', meta: meta([]) },
      ],
      facts: [
        { id: '是否', grain: 'month', type: 'boolean', origin: 'data', meta: meta([]) },
        { id: '标签', grain: 'day', type: 'text', values: ['甲', '乙'], origin: 'data', meta: meta([]) },
      ],
    }
    const first = syntheticInput(sample, 7)
    const second = syntheticInput(sample, 7)
    assert.deepEqual(first, second)
    assert.notDeepEqual(first, syntheticInput(sample, 8))
    assert.equal(first.objects.length, 30)
    assert.equal(first.versionId, 'v')
    assert.ok(first.params.全 >= 0.5 && first.params.全 <= 1.5)
    for (const [index, object] of first.objects.entries()) {
      assert.equal(object.attributes.颜色, ['红', '绿', '蓝'][index % 3])
      assert.equal(object.days.length, 3)
      const sum = object.days.reduce((total, day) => total + day.measures.日, 0)
      assert.equal(sum, object.measures.日)
      assert.ok(object.measures.月 >= 1 && object.measures.月 <= 1000)
      assert.equal(object.facts.是否, false)
      assert.equal(typeof object.previous.measures.日, 'number')
      assert.ok(object.params.个 >= 0.5 && object.params.个 <= 1.5)
      for (const day of object.days) assert.equal(day.facts.标签, '甲')
    }
  })
})

test('checks.ts 里没有具体考核概念', () => {
  const source = readFileSync(new URL('../../engine/src/spec/checks.ts', import.meta.url), 'utf8')
  for (const word of ['安全线', '权重项', '目标线', '极差', '奖金', '新开站', '恶劣', '广州', '深圳']) {
    assert.equal(source.includes(word), false, word)
  }
})

function stripAddress(doc, address) {
  const drop = (list) => {
    if (!Array.isArray(list)) return
    for (let index = list.length - 1; index >= 0; index--) {
      const item = list[index]
      if (item === address || (typeof item === 'string' && item.startsWith(`${address}_`))) list.splice(index, 1)
    }
  }
  const walk = (value) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (Array.isArray(value.source)) drop(value.source)
    if (value.meta && Array.isArray(value.meta.source)) drop(value.meta.source)
    for (const child of Object.values(value)) walk(child)
  }
  walk(doc)
  doc.sourceBlocks = doc.sourceBlocks.filter((block) => block.id !== address && !String(block.id).startsWith(`${address}_`))
}

test('结构核对：缺字段、写错字段名、取值不在范围、source 写成文字，都报 C4 并列出允许的字段', async () => {
  const { shapeCheck } = await import('../../engine/src/spec/shape.ts')
  const spec = {
    inputs: { measures: [{ id: 'm', name: 'm', grain: 'week', meta: { source: 'b1', confidence: 1, status: 'pending' } }], params: [{ id: 'p', name: 'p', origin: 'scheme', meta: { source: [], confidence: 1, status: 'pending' } }], facts: [] },
    nodes: [{ id: 'n', over: 'entity', expr: '1', meta: { source: [], confidence: 1, status: 'pending' } }],
    testCases: [{ id: 't', node: 'n', expect: 1 }],
  }
  const errors = shapeCheck(spec, null)
  const has = (path, re) => errors.some(e => e.check === 'C4' && e.path === path && re.test(e.message))
  assert.ok(has('inputs.measures[0].unit', /缺少/))
  assert.ok(has('inputs.measures[0].grain', /不能是「week」/))
  assert.ok(has('inputs.measures[0].meta.source', /应是数组/))
  assert.ok(has('inputs.params[0].value', /缺少 value/))
  assert.ok(has('nodes[0].name', /缺少/))
  assert.ok(has('testCases[0].expect', /不认识的字段/))
  assert.ok(has('testCases[0].expected', /缺少/))
  assert.ok(errors.find(e => e.path === 'testCases[0].expect').hint.includes('expected'))
  assert.equal(shapeCheck({ nodes: [] }, new Set(['nodes'])).length, 0)
})

test('结构核对：外部下发、待通知的参数写了 value 要报错', async () => {
  const { shapeCheck } = await import('../../engine/src/spec/shape.ts')
  const meta = { source: ['b1'], confidence: 1, status: 'pending' }
  const errors = shapeCheck({ inputs: { measures: [], facts: [], params: [{ id: 'a', name: 'a', origin: 'issued', value: 0, meta }, { id: 'b', name: 'b', origin: 'pending', meta }] } }, null)
  assert.deepEqual(errors.map(e => e.path), ['inputs.params[0].value'])
})

test('C3：notInvolved 写标题地址时盖住整节，到下一个同级或更高级标题为止', () => {
  const blocks = [
    { kind: 'heading', level: 1, text: '背景' },
    { kind: 'paragraph', text: '甲' },
    { kind: 'heading', level: 2, text: '小节' },
    { kind: 'list', items: [{ text: '乙' }] },
    { kind: 'heading', level: 1, text: '正文' },
    { kind: 'paragraph', text: '丙' },
  ]
  const spec = mini()
  spec.notInvolved = [{ source: 'b0', reason: '背景，不涉及计算' }]
  const left = byCheck(checkSpec(spec, treeOf(blocks)), 'C3').map(e => e.message)
  assert.equal(left.some(m => m.includes(' b1 ') || m.includes(' b3i0 ')), false)
  assert.ok(left.some(m => m.includes(' b5 ')))
})

test('C3：大纲引用不算覆盖，疑点 refs 算；下面没有内容的标题是条款，要覆盖', () => {
  const blocks = [
    { kind: 'heading', level: 1, text: '规则' },
    { kind: 'heading', level: 2, text: '(1)条款甲：达成率<=80%的当日按达标计算' },
    { kind: 'heading', level: 2, text: '(2)条款乙' },
    { kind: 'paragraph', text: '乙的内容' },
  ]
  const spec = mini()
  spec.outline.items[0].source = ['b1', 'b3']
  let left = byCheck(checkSpec(spec, treeOf(blocks)), 'C3').map(e => e.message).join('\n')
  assert.match(left, / b1 /)
  assert.match(left, / b3 /)
  assert.doesNotMatch(left, / b0 | b2 /)
  spec.validationIssues = [{ id: 1, problem: '口径不清', refs: ['b1'] }]
  spec.nodes[0].meta.source = ['b3']
  left = byCheck(checkSpec(spec, treeOf(blocks)), 'C3')
  assert.equal(left.length, 0)
})

test('C3：声明了但没有节点用到的输入要报出来', () => {
  const spec = mini()
  spec.inputs.facts = [{ id: '名单甲', name: '名单甲', grain: 'month', type: 'boolean', origin: 'data', meta: { source: ['b0'], confidence: 0.9, status: 'pending' } }]
  const blocks = [{ kind: 'paragraph', text: '甲' }]
  let unused = byCheck(checkSpec(spec, treeOf(blocks)), 'C3').filter(e => e.path === 'inputs.facts[0]')
  assert.equal(unused.length, 1)
  assert.match(unused[0].message, /名单甲/)
  spec.nodes[0].expr = 'if(名单甲, 1, 0)'
  unused = byCheck(checkSpec(spec, treeOf(blocks)), 'C3').filter(e => e.path === 'inputs.facts[0]')
  assert.equal(unused.length, 0)
})

test('C6：roles.lines 的阈值线要被等级的计算用到', () => {
  const spec = mini()
  spec.scales = [{ id: '级', values: ['好', '差'] }]
  spec.inputs.params = [{ id: '线参', name: '线参', origin: 'scheme', value: 1, meta: { source: ['b0'], confidence: 0.9, status: 'pending' } }]
  spec.nodes.push(
    { id: '线', name: '线', over: 'entity', expr: '线参', meta: { source: ['b0'], confidence: 0.9, status: 'pending' } },
    { id: '等级', name: '等级', over: 'entity', expr: 'if(总 >= 线参, "好", "差")', meta: { source: ['b0'], confidence: 0.9, status: 'pending' } },
  )
  Object.assign(spec.roles, { grade: '等级', scale: '级', lines: [{ node: '线', label: '线' }] })
  const blocks = [{ kind: 'paragraph', text: '甲' }]
  const bad = byCheck(checkSpec(spec, treeOf(blocks)), 'C6').filter(e => e.path === 'roles.lines[0].node')
  assert.equal(bad.length, 1)
  spec.nodes[2].expr = 'if(总 >= 线, "好", "差")'
  assert.equal(byCheck(checkSpec(spec, treeOf(blocks)), 'C6').filter(e => e.path === 'roles.lines[0].node').length, 0)
})

test('syntheticInput：没列取值、没默认值的文字属性轮流给占位分组', () => {
  const spec = mini()
  spec.entity.attributes = [{ id: '分组', type: 'text', meta: { source: [], confidence: 0.9, status: 'pending' } }]
  const input = syntheticInput(spec, 1)
  const groups = new Set(input.objects.map(o => o.attributes['分组']))
  assert.deepEqual([...groups].sort(), ['分组1', '分组2', '分组3'])
})
