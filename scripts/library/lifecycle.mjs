// 库的生命周期：新月份的库成为 current 时，同一城市更早月份的库归档（state: archived）。
// 归档只改状态：index.json 条目的 state 和 logSeq，库的 scheme.state，并在变更日志里记一条；库的其他内容不动。
// 归档后的版本在页面上只读（不能提案），但仍可计算和对比。导入（import-city-core.mjs）和应用决策（apply-decisions.mjs）共用。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)

/** index.json 条目 dir 的城市段：`2026-11/广州` → `广州`。 */
export const cityOf = dir => dir.split('/').at(-1)

/**
 * 导入新月份时的参照库：同一城市最近的更早月份（已有库）；没有就取同月份的 `fallback`（默认广州）。
 * @returns {{ base: string, basePeriod: string }}
 */
export function chooseBase({ libraryRoot, city, period, fallback = '广州' }) {
  const indexPath = join(libraryRoot, 'index.json')
  const index = existsSync(indexPath) ? readJson(indexPath) : []
  const earlier = index
    .filter(e => cityOf(e.dir) === city && e.period < period && existsSync(join(libraryRoot, e.dir, 'library.json')))
    .sort((a, b) => b.period.localeCompare(a.period))[0]
  return earlier ? { base: city, basePeriod: earlier.period } : { base: fallback, basePeriod: period }
}

/** 登记为 current 的新版本会取代的、同一城市更早月份的版本（还没归档的）。 */
export function superseded(index, dir) {
  const entry = index.find(e => e.dir === dir)
  if (!entry || entry.state !== 'current') return []
  return index.filter(e => cityOf(e.dir) === cityOf(dir) && e.period < entry.period && e.state !== 'archived')
}

/**
 * 把被 `dir` 取代的更早版本归档。`dir` 的条目不是 current 时什么都不做。
 * @returns {{ archived: string[], undo: () => void }} 归档了哪些 versionId；undo 按字节恢复被改的文件（写入失败时用）。
 */
export function archiveSuperseded({ libraryRoot, dir, now = new Date().toISOString() }) {
  const indexPath = join(libraryRoot, 'index.json')
  const index = readJson(indexPath)
  const old = superseded(index, dir)
  const current = index.find(e => e.dir === dir)
  const saved = [[indexPath, readFileSync(indexPath, 'utf8')]]
  const undo = () => { for (const [file, text] of saved) writeFileSync(file, text) }
  try {
    for (const entry of old) {
      const libPath = join(libraryRoot, entry.dir, 'library.json')
      const lib = readJson(libPath)
      saved.push([libPath, readFileSync(libPath, 'utf8')])
      const seq = (lib.changeLog.at(-1)?.seq ?? 0) + 1
      lib.changeLog.push({ seq, time: now, target: lib.scheme.versionId, field: 'state', before: lib.scheme.state, after: 'archived', reason: `${current.period} 的库 ${current.versionId} 成为 current，上月版本归档`, origin: 'system' })
      lib.scheme.state = 'archived'
      writeJson(libPath, lib)
      entry.state = 'archived'
      entry.logSeq = seq
    }
    if (old.length) writeJson(indexPath, index)
  } catch (error) {
    undo()
    throw error
  }
  return { archived: old.map(e => e.versionId), undo }
}

/**
 * 库自己的 scheme.state 变了（比如决策重审完，draft → current）之后，把 index.json 条目的 state 同步过去，
 * 并在它成为 current 时归档上月。返回归档的 versionId。
 */
export function syncIndexState({ libraryRoot, dir, now }) {
  const indexPath = join(libraryRoot, 'index.json')
  const index = readJson(indexPath)
  const entry = index.find(e => e.dir === dir)
  if (!entry) return []
  const lib = readJson(join(libraryRoot, dir, 'library.json'))
  if (entry.state !== 'archived' && entry.state !== lib.scheme.state) {
    entry.state = lib.scheme.state
    entry.logSeq = lib.changeLog.at(-1)?.seq ?? 0
    writeJson(indexPath, index)
  }
  return archiveSuperseded({ libraryRoot, dir, now }).archived
}
