// F3.4 术语表（docs/ui-guidelines.md 第 5 节）：界面代码里不出现表里列为“不用”的同义词。注释不算。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const ROOT = new URL('../../client-ui/src/client/', import.meta.url).pathname
const BANNED = ['预估', '草算', '正式结算', '结算版', '实测数据', '模拟数据', '假数据', '演示数据', '无映射', '缺数', '未参评']

function files(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

/** Source without comments: line comments and block comments (good enough for this codebase's style). */
const code = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

test('界面代码不用术语表里列为“不用”的词', () => {
  const hits = []
  for (const file of files(ROOT)) {
    const text = code(readFileSync(file, 'utf8'))
    for (const word of BANNED) if (text.includes(word)) hits.push(`${file.slice(ROOT.length)}: ${word}`)
  }
  assert.deepEqual(hits, [])
})

test('术语表写在 ui-guidelines 第 5 节，“不用”的词都在表里', () => {
  const guide = readFileSync(new URL('../../docs/ui-guidelines.md', import.meta.url), 'utf8')
  for (const word of BANNED) assert.ok(guide.includes(word), word)
})
