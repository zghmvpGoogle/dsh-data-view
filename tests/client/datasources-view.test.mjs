// 数据源 page helpers: form ↔ input, validation, display text, and the delete gate.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addressOf, becomePrimaryHint, blankForm, canEdit, driverText, formFromEntry, mappingChoices, messageOf,
  orderedSources, originLabel, originNote, passwordText, portNumber, primarySummary, removeConfirm, removeState,
  rowsText, sourceDisplay, sslText, switchConfirm, testResultText, toDataSourceInput, validateForm,
} from '../../client-ui/src/client/datasources/model.ts'

function entry(over = {}) {
  return {
    id: 'pg-1',
    label: '运营库',
    driver: 'postgres',
    origin: 'page',
    host: '10.0.0.5',
    port: 5432,
    database: 'ops',
    user: 'reader',
    schema: 'public',
    ssl: 'disable',
    mappings: 'data/library/mappings.json',
    primary: false,
    password: true,
    ...over,
  }
}

function filled(over = {}) {
  return { ...blankForm(), label: '运营库', host: '10.0.0.5', database: 'ops', user: 'reader', ...over }
}

test('新建表单用默认端口、schema 和映射文件，空密码不发出，端口是整数', () => {
  const form = blankForm()
  assert.equal(form.port, '5432')
  assert.equal(form.schema, 'public')
  assert.equal(form.ssl, 'disable')
  assert.equal(form.mappings, '', 'a new connection submits an empty mapping file so the host creates one')
  assert.equal(form.password, '')
  assert.equal(form.id, '')
  const input = toDataSourceInput(form)
  assert.equal(input.port, 5432)
  assert.equal(typeof input.port, 'number')
  assert.equal(input.schema, 'public')
  assert.equal(input.mappings, '')
  assert.equal('id' in input, false)
  assert.equal('password' in input, false)
  assert.equal('clearPassword' in input, false)
  assert.equal(JSON.stringify(input).includes('password'), false)
})

test('编辑带 id；空密码不发，新密码才发，清除与新密码互斥', () => {
  const saved = entry()
  const form = formFromEntry(saved)
  assert.equal(form.id, 'pg-1')
  assert.equal(form.password, '', 'saved password is never copied into the form')
  assert.equal(form.host, '10.0.0.5')
  assert.equal(form.port, '5432')
  const kept = toDataSourceInput({ ...form, label: ' 运营库 ', port: ' 15432 ' })
  assert.equal(kept.id, 'pg-1')
  assert.equal(kept.label, '运营库')
  assert.equal(kept.port, 15432)
  assert.equal('password' in kept, false)
  assert.equal('clearPassword' in kept, false)
  const replaced = toDataSourceInput({ ...form, password: 's3cret-value', clearPassword: true })
  assert.equal(replaced.password, 's3cret-value')
  assert.equal('clearPassword' in replaced, false)
  assert.equal(JSON.stringify({ ...replaced, password: undefined }).includes('s3cret-value'), false)
  const cleared = toDataSourceInput({ ...form, password: '', clearPassword: true })
  assert.equal(cleared.clearPassword, true)
  assert.equal('password' in cleared, false)
  const spaced = toDataSourceInput({ ...form, password: ' ' })
  assert.equal(spaced.password, ' ')
})

test('校验：名称、主机、库名、用户名必填，端口 1–65535，错误按字段返回', () => {
  const empty = validateForm(blankForm())
  assert.equal(empty.label, '名称不能为空')
  assert.equal(empty.host, '主机不能为空')
  assert.equal(empty.database, '数据库名不能为空')
  assert.equal(empty.user, '用户名不能为空')
  assert.equal(empty.port, undefined, 'the blank form already has the default port')
  const blankPort = validateForm(filled({ label: '  ', host: ' ', database: '\t', user: '', port: '' }))
  assert.equal(blankPort.label, '名称不能为空')
  assert.equal(blankPort.host, '主机不能为空')
  assert.equal(blankPort.database, '数据库名不能为空')
  assert.equal(blankPort.user, '用户名不能为空')
  assert.equal(blankPort.port, '端口不能为空')
  for (const port of ['0', '65536', '5432.5', '1e3', 'abc', '-1']) {
    assert.equal(validateForm(filled({ port })).port, '端口要是 1–65535 的整数', port)
    assert.equal(portNumber(port), null)
  }
  assert.equal(validateForm(filled({ port: '1' })).port, undefined)
  assert.equal(validateForm(filled({ port: '65535' })).port, undefined)
  assert.equal(portNumber(' 5432 '), 5432)
  assert.deepEqual(validateForm(filled()), {})
  const clash = validateForm(filled({ id: 'pg-2' }), [entry(), entry({ id: 'pg-2', label: '别的' })])
  assert.equal(clash.label, '已有名为「运营库」的数据源')
  assert.equal(validateForm(filled({ id: 'pg-1' }), [entry()]).label, undefined, 'editing itself is not a clash')
  assert.match(validateForm(filled({ label: '名'.repeat(61) })).label, /太长/)
})

test('显示文字：地址、SSL 中文、来源说明，以及启动参数条目', () => {
  const page = sourceDisplay(entry({ ssl: 'require', password: false }))
  assert.equal(page.address, '10.0.0.5:5432/ops')
  assert.equal(addressOf(entry()), '10.0.0.5:5432/ops')
  assert.equal(page.driver, 'PostgreSQL')
  assert.equal(page.ssl, '要求加密')
  assert.equal(sslText('disable'), '不加密')
  assert.equal(sslText('require'), '要求加密')
  assert.equal(sslText('verify-full'), '加密并校验证书')
  assert.equal(page.origin, '页面添加')
  assert.equal(originLabel('page'), '页面添加')
  assert.match(originNote('page'), /页面添加/)
  assert.equal(page.password, '未保存')
  assert.equal(passwordText(entry()), '已保存')
  const env = entry({
    id: 'env', origin: 'env', driver: 'sqlite', host: '', port: 0, database: '/tmp/warehouse.db',
    user: '', schema: '', password: false, primary: true, label: '合成数仓（启动参数）',
  })
  const shown = sourceDisplay(env)
  assert.equal(shown.address, '/tmp/warehouse.db')
  assert.equal(shown.driver, 'SQLite')
  assert.equal(driverText('sqlite'), 'SQLite')
  assert.equal(shown.origin, '启动参数')
  assert.match(shown.originNote, /不能编辑或删除/)
  assert.match(shown.originNote, /设为主数据库/)
  assert.equal(shown.password, '随启动参数提供，页面不显示')
  assert.equal(shown.user, '—')
  assert.equal(shown.schema, '—')
  assert.equal(canEdit(env), false)
  assert.equal(canEdit(entry()), true)
})

test('能不能删除：主库且还有别的数据源时不能删，启动参数条目不能删', () => {
  const primary = entry({ primary: true })
  const other = entry({ id: 'pg-2', label: '备库' })
  const env = entry({ id: 'env', origin: 'env', primary: false, label: '启动参数' })
  const blocked = removeState(primary, [primary, other])
  assert.equal(blocked.allowed, false)
  assert.match(blocked.reason, /主数据库/)
  assert.match(blocked.reason, /设为主数据库/)
  const withEnv = removeState(primary, [primary, env])
  assert.equal(withEnv.allowed, false)
  assert.equal(removeState(other, [primary, other]).allowed, true)
  assert.equal(removeState(other, [primary, other]).reason, '')
  assert.equal(removeState(primary, [primary]).allowed, true, 'the last page source can be removed')
  const envOnly = removeState({ ...env, primary: true }, [env])
  assert.equal(envOnly.allowed, false)
  assert.match(envOnly.reason, /启动参数/)
  assert.equal(removeState(env, [primary, env]).allowed, false)
  assert.match(removeConfirm(primary, [primary]), /样例数据/)
  assert.match(removeConfirm(other, [primary, other]), /密码会一起清除/)
})

test('主库摘要、切换确认，以及第一个连接会成为主库的提示', () => {
  assert.equal(primarySummary({ sources: [], primary: null }), '当前没有主数据库，分析读的是样例数据。')
  const primary = entry({ primary: true })
  assert.equal(
    primarySummary({ sources: [primary], primary: primary.id }),
    '当前主数据库是「运营库」（10.0.0.5:5432/ops）。新的计算、诊断、查询都读这个库。',
  )
  assert.equal(primarySummary({ sources: [primary], primary: 'missing' }), '当前没有主数据库，分析读的是样例数据。')
  assert.equal(switchConfirm('运营库'), '切换后新的计算、诊断、查询都读「运营库」')
  assert.match(becomePrimaryHint([], false), /第一个数据源，保存后会自动成为主数据库/)
  assert.equal(becomePrimaryHint([], true), null)
  assert.match(becomePrimaryHint([entry({ origin: 'env' })], false), /启动参数/)
  assert.match(becomePrimaryHint([entry()], false), /不会自动成为主数据库/)
})

test('测试结果、行数和映射文件选项', () => {
  assert.equal(testResultText({ ok: true, message: '连接成功', version: 'PostgreSQL 16.4', tables: 12 }), '连接成功：PostgreSQL 16.4，12 张表')
  assert.equal(testResultText({ ok: false, message: '密码不对' }), '密码不对')
  assert.equal(testResultText({ ok: false, message: '  ' }), '连接失败')
  assert.equal(testResultText({ ok: true, message: '' }), '连接成功')
  assert.equal(rowsText({ rows: 20, rowsEstimated: true }), '约 20 行')
  assert.equal(rowsText({ rows: 3 }), '3 行')
  assert.deepEqual(mappingChoices(['fixtures/synthetic/mappings.json', 'data/library/mappings.json'], 'custom/mappings.json'), [
    'data/library/mappings.json',
    'fixtures/synthetic/mappings.json',
    'custom/mappings.json',
  ])
  const ordered = orderedSources([entry({ id: 'b', label: '备库' }), entry({ id: 'a', label: '主库', primary: true })])
  assert.deepEqual(ordered.map(item => item.id), ['a', 'b'])
  assert.equal(messageOf(new Error('没有数据源 pg-1')), '没有数据源 pg-1')
  assert.equal(messageOf({ password: 's3cret-value' }), '操作失败，请重试')
  assert.equal(JSON.stringify(messageOf({ password: 's3cret-value' })).includes('s3cret-value'), false)
})
