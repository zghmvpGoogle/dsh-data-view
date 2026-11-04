// F2.6 版本影响默认：默认对比同城上一个月；同城没有更早月份时请用户选，不默认另一个城市；失败写 Remote 给的原因。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareErrorText, defaultFrom, pairHint } from '../../client-ui/src/client/library/compare/defaults.ts'

const v = (city, period, state = 'archived') => ({ versionId: `${city}-${period}`, scope: { values: [city] }, period, state })
const versions = [v('广州', '2026-10', 'current'), v('广州', '2026-09'), v('广州', '2026-08'), v('南昌', '2026-10', 'current')]

test('同城有上月：选最近的更早月份', () => {
  assert.equal(defaultFrom(versions, versions[0]).versionId, '广州-2026-09')
  assert.equal(defaultFrom(versions, versions[1]).versionId, '广州-2026-08')
})

test('同城没有更早月份：不默认，也不拿别的城市', () => {
  assert.equal(defaultFrom(versions, versions[3]), undefined)
  assert.equal(defaultFrom(versions, versions[2]), undefined)
  assert.equal(pairHint({ fromId: '', toId: '南昌-2026-10', target: versions[3] }), '南昌没有更早月份的方案版本，请在左边选一个版本来对比。')
})

test('提示：可对比时为空，同一版本要换', () => {
  assert.equal(pairHint({ fromId: 'a', toId: 'b', target: versions[0] }), null)
  assert.match(pairHint({ fromId: 'a', toId: 'a', target: versions[0] }), /同一个版本/)
  assert.match(pairHint({ fromId: '', toId: '', target: undefined }), /请选择/)
})

test('失败写 Remote 给的原因', () => {
  assert.equal(compareErrorText(new Error('两个版本的站点没有交集')), '对比失败：两个版本的站点没有交集')
  assert.equal(compareErrorText(new Error('  ')), '对比失败，请重新选择版本再试。')
  assert.equal(compareErrorText(null), '对比失败，请重新选择版本再试。')
})
