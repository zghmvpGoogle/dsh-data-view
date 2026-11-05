// 构造一个模拟的 2026-11 月：在仓库的临时副本里，把 reference/2026-10 的方案解析树复制成 reference/2026-11，
// 换掉期间文字，再改几处阈值和一句条款。真实的 reference/ 和 data/ 不受影响。
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyWorkingRepo, REPO } from '../../scripts/library/import-city-core.mjs'

export const EDITS = {
  广州: [
    { what: 'A 级目标线 100 → 98', block: 141, cell: [1, 1], from: '100 ', to: '98 ' },
    { what: '2.1km 时长计分条款：0 分档 目标值*1.15 → 目标值*1.2', block: 43, from: '0 分档=目标值*1.15，80 分档', to: '0 分档=目标值*1.2，80 分档' },
  ],
  深圳: [
    { what: '配送准时率 100 分锚点 96.04% → 96.2%', block: 22, cell: [4, 6], from: '96.04%', to: '96.2%' },
  ],
}

/** 方案里写着期间的文字换成 2026-11（10 月有 31 天，11 月只有 30 天）。 */
const shiftPeriod = text => text
  .replaceAll('2026-10', '2026-11')
  .replaceAll('2026/10/', '2026/11/')
  .replace(/2026\s*年\s*10\s*月/g, match => match.replace('10', '11'))
  .replace(/10\s*月\s*31\s*日/g, match => match.replace('10', '11').replace('31', '30'))

function applyEdit(tree, edit, city) {
  const block = tree.blocks[edit.block]
  const holder = edit.cell ? block.cells.find(c => c.r === edit.cell[0] && c.c === edit.cell[1]) : edit.item !== undefined ? block.items?.[edit.item] : block
  if (!holder || !holder.text.includes(edit.from)) throw new Error(`${city} 没找到要改的原文：${edit.what}`)
  holder.text = holder.text.replace(edit.from, edit.to)
}

/**
 * @param {string[]} cities - 进入 2026-11 的城市（子集即可）。
 * @returns {{ dir: string, cleanup: () => void }} 临时仓库。
 */
export function rehearsalRepo(cities, { edits = EDITS } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsa-rehearsal-'))
  copyWorkingRepo(REPO, dir)
  // the real months after 2026-10 (方案已到的 2026-11 等) leave the copy: the rehearsal builds its own 2026-11
  for (const period of readdirSync(join(dir, 'reference')).filter(p => /^\d{4}-\d{2}$/.test(p) && p > '2026-10')) {
    for (const path of [`reference/${period}`, `data/library/${period}`, `data/library/decisions/${period}.json`, `tests/library/golden-${period}.json`]) {
      rmSync(join(dir, path), { recursive: true, force: true })
    }
  }
  mkdirSync(join(dir, 'reference/2026-11'), { recursive: true })
  for (const city of cities) {
    const tree = JSON.parse(shiftPeriod(readFileSync(join(REPO, 'reference/2026-10', `${city}.json`), 'utf8')))
    for (const edit of edits[city] ?? []) applyEdit(tree, edit, city)
    writeFileSync(join(dir, 'reference/2026-11', `${city}.json`), `${JSON.stringify(tree, null, 2)}\n`)
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

