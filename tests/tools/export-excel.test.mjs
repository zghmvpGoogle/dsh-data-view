// export_excel writes a real xlsx from an engine run. The reader is a minimal unzip (central directory + inflateRawSync).
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { crc32 as zlibCrc32, inflateRawSync } from 'node:zlib'
import { metricCompute, scoreCompute } from '../../tools/src/compute.ts'
import { exportFromRuns } from '../../tools/src/run-cards.ts'
import { writeXlsx } from '../../tools/src/xlsx.ts'
import { tempHost } from '../host/temp-library.mjs'

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff)
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) !== 0x06054b50) continue
    const comment = buf.readUInt16LE(i + 20)
    if (i + 22 + comment === buf.length) return i
  }
  throw new Error('EOCD not found')
}

/** Read a zip from its central directory and inflate each entry. CRC is checked by the caller. */
function unzip(buf) {
  const eocd = findEocd(buf)
  const count = buf.readUInt16LE(eocd + 8)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOff = buf.readUInt32LE(eocd + 16)
  const files = new Map()
  const entries = []
  let p = cdOff
  for (let n = 0; n < count; n++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central directory signature')
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const compSize = buf.readUInt32LE(p + 20)
    const rawSize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOff = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    assert.equal(buf.readUInt32LE(localOff), 0x04034b50, `${name} local header`)
    assert.equal(buf.readUInt32LE(localOff + 14), crc, `${name} local crc`)
    const dataOff = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28)
    const compressed = buf.subarray(dataOff, dataOff + compSize)
    assert.equal(method, 8, `${name} should be raw-deflated`)
    const raw = inflateRawSync(compressed)
    assert.equal(raw.length, rawSize, name)
    entries.push({ name, crc, computed: zlibCrc32(raw) >>> 0, method })
    files.set(name, raw)
    p += 46 + nameLen + extraLen + commentLen
  }
  assert.equal(p, cdOff + cdSize, 'central directory size')
  return { files, entries }
}

function unescapeXml(text) {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

function parseSst(xml) {
  const out = []
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const texts = [...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(part => unescapeXml(part[1]))
    out.push(texts.join(''))
  }
  return out
}

function colIndex(letters) {
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function parseSheet(xml, sst) {
  const rows = []
  for (const match of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rAttr = /(?:^|\s)r="(\d+)"/.exec(match[1])
    const r = rAttr ? Number(rAttr[1]) : rows.length + 1
    const cells = {}
    for (const cell of (match[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /(?:^|\s)r="([A-Z]+)(\d+)"/.exec(cell[1])
      if (!ref) continue
      const type = /(?:^|\s)t="([^"]+)"/.exec(cell[1])
      const v = cell[2] ? /<v>([\s\S]*?)<\/v>/.exec(cell[2]) : null
      let value = null
      if (v) value = type?.[1] === 's' ? sst[Number(v[1])] ?? null : Number(v[1])
      cells[colIndex(ref[1])] = value
    }
    const max = Math.max(-1, ...Object.keys(cells).map(Number))
    rows[r - 1] = Array.from({ length: max + 1 }, (_, i) => (Object.hasOwn(cells, i) ? cells[i] : null))
  }
  return rows
}

function sheetXml(files, name) {
  const wb = files.get('xl/workbook.xml').toString('utf8')
  const rels = files.get('xl/_rels/workbook.xml.rels').toString('utf8')
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tag = new RegExp(`<sheet\\b[^>]*name="${escaped}"[^>]*/>`).exec(wb)
  assert.ok(tag, `sheet ${name}`)
  const id = /r:id="(rId\d+)"/.exec(tag[0])
  assert.ok(id, name)
  const rel = new RegExp(`Id="${id[1]}"[^>]*Target="([^"]+)"`).exec(rels)
  assert.ok(rel, id[1])
  const path = rel[1].startsWith('xl/') ? rel[1] : `xl/${rel[1]}`
  const buf = files.get(path)
  assert.ok(buf, path)
  return buf.toString('utf8')
}

function sheetRows(files, name) {
  return parseSheet(sheetXml(files, name), parseSst(files.get('xl/sharedStrings.xml').toString('utf8')))
}

describe('export_excel writes xlsx', () => {
  test('round-trips a real run: three sheets, station totals and grades, source label, crc', async () => {
    const t = tempHost()
    const dir = mkdtempSync(join(tmpdir(), 'dsa-export-'))
    const prev = process.env.DSA_EXPORT_DIR
    process.env.DSA_EXPORT_DIR = dir
    try {
      const m = await metricCompute(t.svc, { metric: '配送准时率', city: '广州' })
      const s = await scoreCompute(t.svc, { resultId: m.value.resultId })
      const out = exportFromRuns(t.svc, { resultIds: [m.value.resultId, s.value.resultId] })
      assert.ok(out)
      const { value, meta } = out
      assert.equal(value.mock, undefined)
      assert.equal(value.path, join(dir, meta.fileName))
      assert.match(meta.fileName, /样例数据\.xlsx$/)
      assert.deepEqual(value.sheets, ['站点明细', '口径说明', 'Trace 清单'])
      const buf = readFileSync(value.path)
      assert.equal(meta.sizeKb, Math.max(1, Math.round(buf.length / 1024)))
      assert.equal(meta.path, value.path)
      const { files, entries } = unzip(buf)
      for (const entry of entries) assert.equal(entry.computed, entry.crc, entry.name)
      for (const name of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/sharedStrings.xml']) {
        assert.ok(files.has(name), name)
      }
      assert.match(files.get('xl/styles.xml').toString('utf8'), /<b\/>/)
      const run = t.runStore.get(value.runId)
      const stations = sheetRows(files, '站点明细')
      assert.equal(stations.length, run.stations + 1, 'header plus one row per station')
      const header = stations[0]
      const idCol = header.indexOf('站点 ID')
      const totalCol = header.indexOf('总分')
      const gradeCol = header.indexOf('评级')
      const traceCol = header.indexOf('总分 trace id')
      assert.ok(idCol >= 0 && totalCol >= 0 && gradeCol >= 0 && traceCol >= 0)
      const picks = [run.result.scores[0], run.result.scores[9], run.result.scores.at(-1)]
      for (const score of picks) {
        const row = stations.find(r => r[idCol] === score.station)
        assert.ok(row, score.station)
        assert.equal(row[totalCol], score.total.value)
        const grade = run.result.grades.find(g => g.station === score.station)
        assert.equal(row[gradeCol], grade.grade)
        assert.equal(row[traceCol], score.total.trace)
      }
      const defs = sheetRows(files, '口径说明')
      assert.ok(defs.some(row => row[0] === '数据来源' && row[1] === '样例数据'), JSON.stringify(defs.slice(0, 8)))
      assert.ok(defs.some(row => row[0] === '假设' && String(row[1]).includes('样例数据')))
      const traces = sheetRows(files, 'Trace 清单')
      assert.deepEqual(traces[0], ['trace id', '对象', '种类', '值'])
      assert.ok(traces.some(row => row[0] === picks[0].total.trace))
      assert.ok(traces.length > run.stations)
    } finally {
      if (prev === undefined) delete process.env.DSA_EXPORT_DIR
      else process.env.DSA_EXPORT_DIR = prev
      rmSync(dir, { recursive: true, force: true })
      t.cleanup()
    }
  })

  test('writeXlsx escapes &<>"\' and keeps Chinese', () => {
    const raw = `&<>"'中文`
    const mixed = `a&b<c>d"e'f`
    const buf = writeXlsx([{ name: '转义', rows: [[raw], [mixed, 42]] }])
    const { files, entries } = unzip(buf)
    for (const entry of entries) assert.equal(entry.computed, entry.crc, entry.name)
    const sstXml = files.get('xl/sharedStrings.xml').toString('utf8')
    assert.match(sstXml, /&amp;/)
    assert.match(sstXml, /&lt;/)
    assert.match(sstXml, /&gt;/)
    assert.match(sstXml, /&quot;/)
    assert.match(sstXml, /&apos;/)
    assert.match(sstXml, /中文/)
    const sheet = sheetRows(files, '转义')
    assert.equal(sheet[0][0], raw)
    assert.equal(sheet[1][0], mixed)
    assert.equal(sheet[1][1], 42)
    assert.match(files.get('xl/workbook.xml').toString('utf8'), /name="转义"/)
    const cell = /<c r="B2"[^>]*>/.exec(files.get('xl/worksheets/sheet1.xml').toString('utf8'))
    assert.ok(cell && !/t="s"/.test(cell[0]), 'numbers are numeric cells, not shared strings')
  })
})
