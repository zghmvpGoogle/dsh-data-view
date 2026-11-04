// F4.1 统一错误状态：错误写一句中文原因；取数错误按 F1.3 的错误码表；英文、堆栈、文件路径不进正文（原文进技术细节）。
// 扫描：页面端不直接渲染 error.message（放行表写理由）。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { classifyFetchError, FETCH_ERRORS } from '../../fixtures/src/fetch-errors.ts'
import { errorDetail, errorText, errorTitle } from '../../client-ui/src/client/parts/error-text.ts'
import { compareErrorText } from '../../client-ui/src/client/library/compare/defaults.ts'
import { messageOf, testResultText } from '../../client-ui/src/client/datasources/model.ts'

describe('errorText', () => {
  test('每个取数错误码写它的中文原因', () => {
    const samples = {
      'no-station-mapping': '缺少站点实体映射', 'no-mappings': '没有任何度量映射', 'mapping-file': '找不到映射文件 /x/m.json',
      'no-source': '还没有主数据库', 'no-stations': '主数据库 里没有 广州 2026-10 的站点', timeout: 'canceling statement due to statement timeout',
      connect: 'connect ECONNREFUSED 127.0.0.1:5432', query: 'relation "x" does not exist',
    }
    for (const rule of FETCH_ERRORS) {
      const message = samples[rule.code]
      assert.ok(message, rule.code)
      assert.equal(classifyFetchError(message).code, rule.code)
      assert.equal(errorText(new Error(message)), rule.reason)
    }
  })
  test('主机给的中文原因照写；英文、堆栈、路径写“出错了”，原文进悬停', () => {
    assert.equal(errorText(new Error('提案已经应用过了')), '提案已经应用过了')
    assert.equal(errorText(new Error('TypeError: Cannot read properties of undefined')), '出错了，请重试')
    assert.equal(errorText(new Error('读不到 /home/u/data/library/x.json')), '出错了，请重试')
    assert.equal(errorText(new Error('保存失败\n    at save (file.ts:1:1)')), '出错了，请重试')
    assert.equal(errorTitle(new Error('TypeError: boom')), 'TypeError: boom')
    assert.equal(errorTitle(new Error('提案已经应用过了')), undefined)
    assert.equal(errorText(null), '出错了，请重试')
    assert.equal(errorText('x', '操作失败'), '操作失败')
    assert.equal(errorDetail({ message: ' m ' }), 'm')
  })
  test('各页面的包装：数据源、映射、版本对比', () => {
    assert.equal(messageOf(new Error('Unexpected token < in JSON')), '操作失败，请重试')
    assert.equal(testResultText({ ok: false, message: 'getaddrinfo ENOTFOUND db.local' }), classifyFetchError('getaddrinfo').reason)
    assert.equal(compareErrorText(new Error('两个版本的站点没有交集')), '对比失败：两个版本的站点没有交集')
    assert.equal(compareErrorText(new Error('Internal Server Error')), '对比失败，请重新选择版本再试。')
  })
})

const ROOT = new URL('../../client-ui/src/client/', import.meta.url).pathname
/** Files allowed to read `.message`, with the reason. */
const ALLOW = {
  'parts/error-text.ts': '唯一读原文的地方',
  'remote.ts': 'Remote 调用把主机的错误包成 Error 抛出，不渲染',
  'index.ts': '发送消息失败时把宿主的结果包成 Error 抛出，不渲染',
  'proposals/actions.ts': '按原文判断要不要改成在对话里确认，不渲染',
  'turn/turn-cards.ts': '读会话事件里的 message 字段（消息对象，不是错误）',
}

function files(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

test('页面端没有直接读 error.message 的地方（放行表写理由）', () => {
  const hits = []
  for (const file of files(ROOT)) {
    const rel = file.slice(ROOT.length)
    if (ALLOW[rel]) continue
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const [i, line] of text.split('\n').entries()) {
      if (/\b(?:error|err|e|reason|caught)\)?\??\.message\b/.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 80)}`)
    }
  }
  assert.deepEqual(hits, [])
})
