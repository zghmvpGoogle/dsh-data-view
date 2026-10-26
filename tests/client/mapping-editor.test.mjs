// 度量与映射 editor: expression round-trip, column guesses, trial copy, unmapped-first order,
// and a new data source submitting an empty mapping file.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankForm, formFromEntry, mappingChoices, toDataSourceInput } from '../../client-ui/src/client/datasources/model.ts'
import {
  assembleValue, fillBlanks, formatTrialValue, guessColumns, initialMeasureFields, measureAskText, measureDraft,
  measureDraftError, parseValue, placeOf, sortUnmappedFirst, stationAskText, stationDraft, stationHeadline,
  trialDisplay,
} from '../../client-ui/src/client/library/measures/editor.ts'

const CANONICAL = [
  'sum("推配单量")',
  'count(*)',
  'avg("配送准时率")',
  'max("目标")',
  'min("下限")',
  'sum("分子") / nullif(sum("分母"), 0)',
]

test('取值表达式能拼出来，也能解析回去；解析不了的留在自定义表达式', () => {
  for (const expression of CANONICAL) {
    const parts = parseValue(expression)
    assert.equal(assembleValue(parts), expression, expression)
    assert.equal(assembleValue(parseValue(assembleValue(parts))), expression)
  }
  assert.equal(parseValue('sum("推配单量")').mode, 'sum')
  assert.equal(parseValue('count(*)').column, '')
  assert.equal(parseValue('  count( * )  ').mode, 'count')
  const ratio = parseValue('sum("二点一公里以内单均配送时长_分子") / nullif(sum("二点一公里以内单均配送时长_分母"), 0)')
  assert.equal(ratio.mode, 'ratio')
  assert.equal(ratio.numerator, '二点一公里以内单均配送时长_分子')
  assert.equal(ratio.denominator, '二点一公里以内单均配送时长_分母')
  const custom = 'avg("配送准时率") filter (where "配送准时率" > 0)'
  const parsed = parseValue(`  ${custom}  `)
  assert.equal(parsed.mode, 'custom')
  assert.equal(parsed.custom, custom)
  assert.equal(assembleValue(parsed), custom)
  assert.equal(assembleValue({ mode: 'sum', column: '', numerator: '', denominator: '', custom: '' }), '')
  assert.equal(assembleValue({ mode: 'ratio', column: '', numerator: '分子', denominator: '', custom: '' }), '')
  const fields = initialMeasureFields({
    table: 'report_配送时长考核', value: custom, sql: '', note: '口径', filter: '"是否自提" = 0',
    keyColumn: '站点ID', dateColumn: '日期', monthColumn: '',
  }, [])
  assert.equal(fields.value.mode, 'custom')
  assert.equal(fields.value.custom, custom)
  assert.equal(fields.table, 'report_配送时长考核')
  assert.equal(fields.filter, '"是否自提" = 0')
  assert.equal(fields.timeKind, 'date')
  assert.equal(fields.timeColumn, '日期')
  const drafted = measureDraft({
    ...fields,
    value: { mode: 'sum', column: '推配单量', numerator: '', denominator: '', custom: '' },
    timeKind: 'month',
    timeColumn: '月份',
  })
  assert.equal(drafted.kind, 'measure')
  assert.equal(drafted.value, 'sum("推配单量")')
  assert.equal(drafted.monthColumn, '月份')
  assert.equal('dateColumn' in drafted, false)
  assert.equal(drafted.filter, '"是否自提" = 0')
  assert.equal(measureDraftError({ ...fields, table: '' }), '要选一张表')
})

test('默认列猜测：站点ID 当键，日期优先于月份', () => {
  const both = guessColumns(['城市', '配送站点ID', '站点ID', '统计日期', '月份', '推配单量'])
  assert.equal(both.keyColumn, '站点ID')
  assert.equal(both.timeKind, 'date')
  assert.equal(both.timeColumn, '统计日期')
  const monthOnly = guessColumns(['站点名称', '月份', '上级站点ID'])
  assert.equal(monthOnly.keyColumn, '上级站点ID')
  assert.equal(monthOnly.timeKind, 'month')
  assert.equal(monthOnly.timeColumn, '月份')
  assert.equal(guessColumns(['业务日期', '日期']).timeColumn, '日期')
  const none = guessColumns(['单量'])
  assert.equal(none.keyColumn, '')
  assert.equal(none.timeKind, 'date')
  assert.equal(none.timeColumn, '')
  const filled = initialMeasureFields(
    { table: 't', value: 'sum("推配单量")', sql: '', note: '', filter: '', keyColumn: '', dateColumn: '', monthColumn: '' },
    ['城市', '站点ID', '日期', '推配单量'],
  )
  assert.equal(filled.keyColumn, '站点ID')
  assert.equal(filled.timeKind, 'date')
  assert.equal(filled.timeColumn, '日期')
  assert.equal(filled.value.mode, 'sum')
  assert.equal(filled.value.column, '推配单量')
  const kept = fillBlanks({ ...filled, keyColumn: '手选键', timeColumn: '手选日' }, ['站点ID', '日期'])
  assert.equal(kept.keyColumn, '手选键')
  assert.equal(kept.timeColumn, '手选日')
  const blank = fillBlanks({ ...filled, keyColumn: '', timeKind: 'date', timeColumn: '' }, ['站点ID', '月份'])
  assert.equal(blank.keyColumn, '站点ID')
  assert.equal(blank.timeKind, 'month')
  assert.equal(blank.timeColumn, '月份')
})

test('试算结果用中文：通过或没通过、有值站点、问题和样例，合成数据要标明', () => {
  const sample = Array.from({ length: 21 }, (_, index) => ({ station: `s${index}`, name: index === 0 ? '' : `站${index}`, value: index === 2 ? null : index + 0.00001 }))
  const passed = trialDisplay({
    ok: true, kind: 'measure', stations: 20, withValue: 12, missing: ['s1', 's2'], missingCount: 2,
    problems: [], warnings: ['合成数据：只说明映射在合成库上能取到数，不代表真实库'], sample, sql: 'select 1',
    source: { synthetic: true },
  })
  assert.equal(passed.headline, '通过')
  assert.equal(passed.coverage, '12 / 20 个站点有值')
  assert.equal(passed.syntheticNote, '合成数据')
  assert.equal(passed.missing, '没取到值的站点：s1、s2')
  assert.equal(passed.sample.length, 20)
  assert.equal(passed.sample[0].name, 's0', 'a blank name falls back to the station id')
  assert.equal(passed.sample[2].value, '空')
  assert.equal(passed.sql, 'select 1')
  const failed = trialDisplay({
    ok: false, kind: 'measure', stations: 4, withValue: 0, missing: [], missingCount: 0,
    problems: ['查询报错：列不存在'], warnings: [], sample: [], sql: '', source: { synthetic: false },
  })
  assert.equal(failed.headline, '没通过')
  assert.deepEqual(failed.problems, ['查询报错：列不存在'])
  assert.equal(failed.syntheticNote, '')
  assert.equal(failed.missing, '')
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
  const listed = trialDisplay({
    ok: true, kind: 'measure', stations: 10, withValue: 1, missing: many, missingCount: 9,
    problems: [], warnings: [], sample: [], sql: 'select 1', source: { synthetic: false },
  })
  assert.match(listed.missing, /等 9 个/)
  assert.equal(trialDisplay({
    ok: true, kind: 'entity', stations: 7, withValue: 7, missing: [], missingCount: 0,
    problems: [], warnings: [], sample: [], sql: 'select 1', source: { synthetic: false },
  }).coverage, '7 个站点')
  assert.equal(formatTrialValue(-0), '0')
  assert.equal(formatTrialValue(1.23456), '1.2346')
})

test('没有映射的度量排在前面，其余顺序不动', () => {
  const rows = [
    { id: 'a', state: 'verified' },
    { id: 'b', state: 'unmapped' },
    { id: 'c', state: 'unknown' },
    { id: 'd', state: 'unverified' },
    { id: 'e', state: 'failed' },
  ]
  assert.deepEqual(sortUnmappedFirst(rows, row => row.state).map(row => row.id), ['b', 'c', 'a', 'd', 'e'])
  assert.deepEqual(sortUnmappedFirst(rows.filter(row => row.state === 'verified'), row => row.state).map(row => row.id), ['a'])
})

test('新建数据源提交空映射文件，编辑已有连接保持原路径', () => {
  const form = blankForm()
  assert.equal(form.mappings, '')
  const input = toDataSourceInput(form)
  assert.equal(input.mappings, '')
  assert.equal('mappings' in input, true)
  const saved = {
    id: 'pg-1', label: '运营库', driver: 'postgres', origin: 'page', host: '10.0.0.5', port: 5432,
    database: 'ops', user: 'reader', schema: 'public', ssl: 'disable', mappings: 'data/library/mappings/pg-1.json',
    primary: false, password: true,
  }
  const edited = formFromEntry(saved)
  assert.equal(edited.mappings, 'data/library/mappings/pg-1.json')
  assert.equal(toDataSourceInput(edited).mappings, 'data/library/mappings/pg-1.json')
  assert.equal(formFromEntry({ ...saved, mappings: '  ' }).mappings, '')
  const creating = mappingChoices(['fixtures/synthetic/mappings.json'], '', true)
  assert.equal(creating[0], '')
  assert.ok(creating.includes('data/library/mappings.json'))
  assert.ok(creating.includes('fixtures/synthetic/mappings.json'))
  const station = stationDraft('select 1', '')
  assert.equal(station.kind, 'entity')
  assert.equal('note' in station, false)
  assert.equal(stationHeadline(false, '合成数仓'), '还没有站点映射 · 主数据库「合成数仓」')
  assert.equal(placeOf({ label: '广州合作商站点考核 2026-10', period: '2026-10', scope: { values: ['广州'] } }).city, '广州')
  assert.equal(measureAskText('广州', '2026-10', '推配单量', 'pushed_delivery_orders'), '为 广州 2026-10 的度量“推配单量”（pushed_delivery_orders）建字段映射：用 mapping_propose 找候选，按 /mapping-verify 核对口径，再用 mapping_save 保存。')
  assert.equal(stationAskText('中山、珠海', '2026-10'), '为 中山、珠海 2026-10 建站点映射（站点列表），核对后用 mapping_save（kind: entity）保存。')
})
