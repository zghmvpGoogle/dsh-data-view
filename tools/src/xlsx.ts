// Minimal .xlsx writer: OOXML package in a zip we build ourselves (CRC32 + deflate). No third-party dependency.
import { deflateRawSync } from 'node:zlib'

/** One worksheet. `null` is an empty cell; numbers are numeric cells; strings go through the shared-string table. */
export interface XlsxSheet {
  name: string
  rows: readonly (readonly (string | number | null)[])[]
}

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

/** CRC-32 (ISO 3309 / ZIP) of uncompressed bytes. */
function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    const byte = data[i] ?? 0
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Excel sheet name: ≤31 characters, no `[]:*?/\`, unique, not wrapped in quotes. */
function safeSheetName(raw: string, used: Set<string>): string {
  const cleaned = [...raw.replace(/[\[\]:*?/\\]/g, ' ').replace(/[\u0000-\u001f]/g, '')]
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '')
    .trim()
  const base = [...(cleaned || 'Sheet')].slice(0, 31).join('')
  let name = base
  let n = 2
  while (used.has(name.toLowerCase())) {
    const suffix = ` ${n++}`
    name = `${[...base].slice(0, Math.max(0, 31 - [...suffix].length)).join('')}${suffix}`
  }
  used.add(name.toLowerCase())
  return name
}

function xmlText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function colName(index: number): string {
  let n = index + 1
  let s = ''
  while (n > 0) {
    n--
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26)
  }
  return s
}

function numberText(n: number): string {
  if (Object.is(n, -0)) return '0'
  return String(n)
}

function isStringCell(value: string | number | null): value is string {
  return typeof value === 'string' || (typeof value === 'number' && !Number.isFinite(value))
}

function collectStrings(sheets: readonly XlsxSheet[]): { map: Map<string, number>; count: number } {
  const map = new Map<string, number>()
  let count = 0
  const add = (text: string): void => {
    count++
    if (!map.has(text)) map.set(text, map.size)
  }
  for (const sheet of sheets) {
    for (const row of sheet.rows) {
      for (const value of row) {
        if (typeof value === 'string') add(value)
        else if (typeof value === 'number' && !Number.isFinite(value)) add(String(value))
      }
    }
  }
  return { map, count }
}

function sharedStringsXml(map: Map<string, number>, count: number): string {
  const items = [...map.entries()].sort((a, b) => a[1] - b[1]).map(([text]) => {
    const space = /^\s|\s$|[\n\t]/.test(text) ? ' xml:space="preserve"' : ''
    return `<si><t${space}>${xmlText(text)}</t></si>`
  })
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${count}" uniqueCount="${map.size}">${items.join('')}</sst>`
}

function worksheetXml(rows: readonly (readonly (string | number | null)[])[], strings: Map<string, number>): string {
  const body: string[] = []
  let maxRow = 0
  let maxCol = -1
  rows.forEach((row, r) => {
    const cells: string[] = []
    row.forEach((value, c) => {
      if (value === null || value === undefined) return
      const ref = `${colName(c)}${r + 1}`
      const style = r === 0 ? ' s="1"' : ''
      if (typeof value === 'number' && Number.isFinite(value)) {
        cells.push(`<c r="${ref}"${style}><v>${numberText(value)}</v></c>`)
      } else if (isStringCell(value) || typeof value === 'number') {
        const text = typeof value === 'number' ? String(value) : value
        const idx = strings.get(text)
        if (idx === undefined) return
        cells.push(`<c r="${ref}" t="s"${style}><v>${idx}</v></c>`)
      }
      if (c > maxCol) maxCol = c
    })
    if (!cells.length && row.length === 0) return
    body.push(cells.length ? `<row r="${r + 1}">${cells.join('')}</row>` : `<row r="${r + 1}"/>`)
    maxRow = r + 1
  })
  const dimension = maxRow > 0 && maxCol >= 0 ? `<dimension ref="A1:${colName(maxCol)}${maxRow}"/>` : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${dimension}<sheetData>${body.join('')}</sheetData></worksheet>`
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

function contentTypesXml(sheetCount: number): string {
  const overrides = [
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>',
    ...Array.from({ length: sheetCount }, (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`),
  ]
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join('')}</Types>`
}

function workbookXml(names: readonly string[]): string {
  const sheets = names.map((name, i) => `<sheet name="${xmlText(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets}</sheets></workbook>`
}

function workbookRels(sheetCount: number): string {
  const rels = [
    ...Array.from({ length: sheetCount }, (_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`),
    `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    `<Relationship Id="rId${sheetCount + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`,
  ]
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`
}

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`

function dosDateTime(d: Date): { time: number; date: number } {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  return { time, date }
}

interface ZipPart { name: string; data: Buffer }

/** Zip of stored parts. Method 8 (raw deflate); sizes and CRC live in the local header and the central directory. */
function zip(parts: readonly ZipPart[]): Buffer {
  const { time, date } = dosDateTime(new Date())
  const chunks: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const part of parts) {
    const name = Buffer.from(part.name, 'utf8')
    const raw = part.data
    const compressed = deflateRawSync(raw)
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, name, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + compressed.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(parts.length, 8)
  eocd.writeUInt16LE(parts.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...chunks, cd, eocd])
}

function xmlPart(name: string, xml: string): ZipPart {
  return { name, data: Buffer.from(xml, 'utf8') }
}

/**
 * Write a workbook. The first row of each sheet uses the bold cell style.
 * @param sheets - names and rows. Illegal sheet-name characters are replaced; names are truncated to 31 characters.
 * @returns zip bytes of a spreadsheetml package.
 */
export function writeXlsx(sheets: readonly XlsxSheet[]): Buffer {
  const used = new Set<string>()
  const names = sheets.map(sheet => safeSheetName(sheet.name, used))
  const { map, count } = collectStrings(sheets)
  const parts: ZipPart[] = [
    xmlPart('[Content_Types].xml', contentTypesXml(sheets.length)),
    xmlPart('_rels/.rels', ROOT_RELS),
    xmlPart('xl/workbook.xml', workbookXml(names)),
    xmlPart('xl/_rels/workbook.xml.rels', workbookRels(sheets.length)),
    xmlPart('xl/styles.xml', STYLES_XML),
    xmlPart('xl/sharedStrings.xml', sharedStringsXml(map, count)),
    ...sheets.map((sheet, i) => xmlPart(`xl/worksheets/sheet${i + 1}.xml`, worksheetXml(sheet.rows, map))),
  ]
  return zip(parts)
}
