// Locate text of one city's scheme tree inside another city's tree.
//
// All 10 city schemes come from one template, but the parsed trees differ in block numbers
// (a paragraph split in two shifts every later block), in how table cells are merged or
// split, and in a few numbers. A quote from the base library therefore cannot keep its
// address. This module finds where a quote went, and says how sure it is.
//
// Method
//   1. Every text unit (paragraph, heading, list item, table cell) gets a comparison key:
//      whitespace removed, every city name replaced by one placeholder, runs like
//      "太原+晋中" collapsed into one placeholder. "（广州）" and "（深圳）" then compare equal.
//   2. Blocks of the two trees are aligned (longest common subsequence on the keys of whole
//      blocks); blocks that changed between two aligned neighbours are paired by position or
//      by text similarity. Inside each paired block, units are aligned the same way.
//   3. A quote is resolved through that alignment:
//        exact      the unit is identical (modulo whitespace and city names)
//        fragment   the quote is a part of an identical unit
//        contained  the unit changed, but the target unit still contains the quote
//        split      the quote now spans several consecutive target units (all are cited)
//        renumbered the paired unit differs only in its list number, e.g. （3）暂无 → 暂无
//        changed    the paired unit has other text (a number was edited): the whole target
//                   unit is cited and the caller must re-read the value
//        searched   no alignment; one single target unit contains the quote (nearest wins)
//        similar    no alignment, one target unit is clearly the most similar (>= 0.75): cited whole
//        unresolved nothing safe found. Never guessed: the caller lists it for a human.

const CITY = '\uE000' // private-use character: stands for any city name inside a key
/** A year and month ("2026 年10 月") compares equal to any other: the same clause in another month's scheme is the same clause. */
const YEAR_MONTH = /20\d\d\s*年\s*\d{1,2}\s*月/y
const MONTH = '\uE001'
const CITY_SEPARATORS = new Set(['、', ',', '，', '+', '＋'])
const OPEN = new Set(['（', '('])
const CLOSE = new Set(['）', ')'])

/**
 * Split a text into comparison tokens: one char per token, whitespace dropped, city names masked.
 * A run of cities ("太原+晋中") and a pair of brackets that wraps exactly such a run ("（广州）")
 * each collapse into one placeholder, so "（广州）配送完成单量" and "太原配送完成单量" compare equal.
 */
export function tokenize(text, names) {
  const raw = []
  const src = text ?? ''
  for (let i = 0; i < src.length;) {
    if (/\s/.test(src[i])) { i += 1; continue }
    YEAR_MONTH.lastIndex = i
    const month = YEAR_MONTH.exec(src)
    if (month) { raw.push({ ch: MONTH, start: i, end: i + month[0].length }); i += month[0].length; continue }
    const name = names.find(n => src.startsWith(n, i))
    if (name) { raw.push({ ch: CITY, start: i, end: i + name.length }); i += name.length; continue }
    raw.push({ ch: src[i], start: i, end: i + 1 }); i += 1
  }
  const tokens = []
  for (let k = 0; k < raw.length; k++) {
    const wrapped = OPEN.has(raw[k].ch) && raw[k + 1]?.ch === CITY
    const first = wrapped ? k + 1 : k
    if (raw[first].ch !== CITY) { tokens.push(raw[k]); continue }
    let last = first
    while (last + 2 < raw.length && CITY_SEPARATORS.has(raw[last + 1].ch) && raw[last + 2].ch === CITY) last += 2
    const closed = wrapped && CLOSE.has(raw[last + 1]?.ch)
    if (wrapped && !closed) { tokens.push(raw[k]); k = first - 1; continue } // "（" belongs to an outer bracket
    tokens.push({ ch: CITY, start: raw[closed ? k : first].start, end: raw[closed ? last + 1 : last].end })
    k = closed ? last + 1 : last
  }
  return { key: tokens.map(t => t.ch).join(''), tokens }
}

/** The part of `unit.text` that the key range [from, from + length) covers, whitespace kept as in the tree. */
function excerpt(unit, from, length) {
  return unit.text.slice(unit.tokens[from].start, unit.tokens[from + length - 1].end)
}

/** Text units of a tree in reading order. Table cells are sorted by row and column. */
export function buildIndex(tree, names) {
  const units = [], byAddress = new Map(), blocks = []
  tree.blocks.forEach((block, index) => {
    const raw = block.kind === 'table'
      ? [...block.cells].sort((x, y) => x.r - y.r || x.c - y.c).map(c => [`b${index}r${c.r}c${c.c}`, c.text])
      : block.kind === 'list'
        ? block.items.map((item, j) => [`b${index}i${j}`, item.text])
        : [[`b${index}`, block.text]]
    const own = raw.map(([address, text]) => {
      const { key, tokens } = tokenize(text, names)
      const unit = { address, block: index, text: text ?? '', key, tokens, pos: units.length }
      units.push(unit)
      byAddress.set(address, unit)
      return unit
    })
    const kind = block.kind === 'table' ? 'table' : block.kind === 'list' ? 'list' : 'text'
    blocks.push({ index, kind, units: own, key: own.map(u => u.key).filter(Boolean).join('\u0000') })
  })
  return { tree, units, byAddress, blocks }
}

// ---------- alignment ----------

/** Longest common subsequence of two key arrays; returns index pairs [i, j]. */
function lcs(a, b) {
  const n = a.length, m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const pairs = []
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) { pairs.push([i, j]); i++; j++ } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++
  }
  return pairs
}

/** Dice coefficient on character bigrams: 1 for equal strings, 0 for unrelated ones. */
export function similarity(a, b) {
  if (a === b) return 1
  if (a.length < 2 || b.length < 2) return 0
  const grams = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1) } return m }
  const ga = grams(a), gb = grams(b)
  let common = 0
  for (const [g, n] of ga) common += Math.min(n, gb.get(g) ?? 0)
  return (2 * common) / (a.length - 1 + b.length - 1)
}

/**
 * Pair the items of two unmatched stretches that sit between the same two anchors.
 * Equal lengths pair by position (a cell whose number was edited keeps its place);
 * otherwise an order-preserving best match by text similarity, threshold 0.5.
 */
function pairGap(left, right, keyOf, ok) {
  if (!left.length || !right.length) return []
  if (left.length === right.length) return left.map((l, i) => [l, right[i]]).filter(([l, r]) => ok(l, r))
  const m = left.length, n = right.length
  const sim = left.map(l => right.map(r => (ok(l, r) ? similarity(keyOf.left(l), keyOf.right(r)) : 0)))
  const best = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    const s = sim[i - 1][j - 1]
    best[i][j] = Math.max(best[i - 1][j], best[i][j - 1], s >= 0.5 ? best[i - 1][j - 1] + s : 0)
  }
  const pairs = []
  for (let i = m, j = n; i > 0 && j > 0;) {
    if (best[i][j] === best[i - 1][j]) i--
    else if (best[i][j] === best[i][j - 1]) j--
    else { pairs.push([left[i - 1], right[j - 1]]); i--; j-- }
  }
  return pairs.reverse()
}

/** Align two sequences: exact anchors by LCS, then gaps. Returns [{a, b, exact}] with indices into the inputs. */
function alignSequences(aKeys, bKeys, keyOf, ok = () => true) {
  const anchors = lcs(aKeys, bKeys)
  const out = []
  let pi = -1, pj = -1
  for (const [i, j] of [...anchors, [aKeys.length, bKeys.length]]) {
    const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k)
    for (const [a, b] of pairGap(range(pi + 1, i), range(pj + 1, j), keyOf, ok)) out.push({ a, b, exact: false })
    if (i < aKeys.length) out.push({ a: i, b: j, exact: true })
    pi = i; pj = j
  }
  return out
}

/** Pair every base block (and unit) with its counterpart in the target tree, where there is one. */
export function alignTrees(A, B) {
  const blockPairs = new Map() // base block index → {target, exact}
  const found = alignSequences(
    A.blocks.map(b => b.key), B.blocks.map(b => b.key),
    { left: i => A.blocks[i].key, right: j => B.blocks[j].key },
    (i, j) => A.blocks[i].kind === B.blocks[j].kind,
  )
  for (const p of found) blockPairs.set(p.a, { target: p.b, exact: p.exact })

  const unitPairs = new Map() // base unit address → {unit, exact}
  for (const [bi, { target, exact }] of blockPairs) {
    const left = A.blocks[bi].units.filter(u => u.key), right = B.blocks[target].units.filter(u => u.key)
    if (exact && left.length === right.length) { left.forEach((u, k) => unitPairs.set(u.address, { unit: right[k], exact: true })); continue }
    const pairs = alignSequences(left.map(u => u.key), right.map(u => u.key), { left: i => left[i].key, right: j => right[j].key })
    for (const p of pairs) unitPairs.set(left[p.a].address, { unit: right[p.b], exact: p.exact })
  }
  return { blockPairs, unitPairs }
}

// ---------- section numbers ----------

const SIGNATURE = /^北京三快|^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日$/

/**
 * Section label of every block, the way the libraries write `sourceBlocks[].section`:
 * `三` for a chapter, `2` for "2、考核指标", `4.10` for a numbered sub-heading, `附则3`,
 * `Q&A`, and `落款` for the signature lines.
 */
export function sectionLabels(tree) {
  let h1 = '', h2 = '', h3 = ''
  return tree.blocks.map(block => {
    const text = (block.text ?? '').replace(/\s+/g, ' ').trim()
    if (block.kind === 'heading') {
      if (block.level === 1) {
        const m = /^([一二三四五六七八九十]+)、\s*(.*)$/.exec(text)
        h1 = m ? (m[2].startsWith('Q&A') ? 'Q&A' : m[1]) : text
        h2 = ''; h3 = ''
      } else if (block.level === 2) {
        const m = /^(\d+)、/.exec(text) ?? /^(附则\s*\d+)/.exec(text)
        if (m) { h2 = m[1].replace(/\s+/g, ''); h3 = '' }
      } else if (block.level === 3) {
        const m = /^(\d+\.\d+)(?!\d)/.exec(text)
        if (m) h3 = m[1]
      }
    } else if (block.kind === 'paragraph' && SIGNATURE.test(text)) return '落款'
    return h3 || h2 || h1
  })
}

// ---------- relocation of quotes ----------

const SHORT = 12 // keys up to this length (table numbers, labels) may be paired by position alone

/** Drop a leading list number such as （3）, (2), ① or 4.1 so that renumbered items compare equal. */
const stripNumbering = key => key.replace(/^(?:[（(]?[\d一二三四五六七八九十]+[）)]|[①②③④⑤⑥⑦⑧⑨⑩]|\d+(?:\.\d+)+)[、.．]?/, '')

export class Relocator {
  /**
   * @param baseTree   tree the base library cites
   * @param targetTree tree of the new city
   * @param names      every city name that may appear in scheme text (masked in comparisons)
   */
  constructor(baseTree, targetTree, names) {
    this.names = [...names].sort((a, b) => b.length - a.length)
    this.A = buildIndex(baseTree, this.names)
    this.B = buildIndex(targetTree, this.names)
    this.sections = sectionLabels(targetTree)
    Object.assign(this, alignTrees(this.A, this.B))
  }

  key(text) { return tokenize(text, this.names).key }

  /** Position in the target tree where a base unit should be, from its nearest paired earlier block. */
  expected(baseUnit) {
    for (let b = baseUnit.block; b >= 0; b--) {
      const pair = this.blockPairs.get(b)
      if (pair) return Math.min(this.B.blocks.length - 1, pair.target + (baseUnit.block - b))
    }
    return 0
  }

  /** Result piece for the part of target unit `tu` covered by key `kq` (the whole unit when equal). */
  piece(tu, kq) {
    if (kq === tu.key) return { unit: tu.address, text: tu.text, whole: true }
    const at = tu.key.indexOf(kq)
    return { unit: tu.address, text: excerpt(tu, at, kq.length), whole: false }
  }

  /** The quote spans several consecutive target units: cite each one, whole or the covered part. */
  findSplit(kq, expectedBlock) {
    if (kq.length < 6) return null
    const units = this.B.units.filter(u => u.key)
    const hits = []
    for (let s = 0; s < units.length; s++) {
      let concat = ''
      for (let e = s; e < Math.min(units.length, s + 5); e++) {
        concat += units[e].key
        if (e === s) continue
        const at = concat.indexOf(kq)
        if (at >= 0 && at < units[s].key.length && at + kq.length > units[s].key.length) {
          // The match must end inside unit e, otherwise a shorter window already holds it.
          if (at + kq.length <= concat.length - units[e].key.length) continue
          const pieces = []
          let offset = 0
          for (let k = s; k <= e; k++) {
            const u = units[k], from = Math.max(0, at - offset), to = Math.min(u.key.length, at + kq.length - offset)
            if (to > from) pieces.push(from === 0 && to === u.key.length ? { unit: u.address, text: u.text, whole: true } : { unit: u.address, text: excerpt(u, from, to - from), whole: false })
            offset += u.key.length
          }
          hits.push({ pieces, distance: Math.abs(units[s].block - expectedBlock) })
          break
        }
      }
    }
    if (!hits.length) return null
    hits.sort((x, y) => x.distance - y.distance)
    return hits.length > 1 && hits[0].distance === hits[1].distance ? null : hits[0].pieces
  }

  /**
   * Find where base quote `quote`, cited at base address `address`, is in the target tree.
   * @returns {{status: string, pieces: {unit: string, text: string, whole: boolean}[], note?: string}}
   */
  locate(address, quote) {
    return this.widen(address, quote, this.locateExact(address, quote))
  }

  /**
   * Guide round 1 rule 1 (merged cells are cited whole). When the base quote is a whole base unit, the target
   * unit that now holds it is cited whole too: a target unit longer than the base unit is a merged cell (or an
   * item the parser joined), and citing only the matching part would leave out the rest of that cell. A quote that
   * was already only a part of its base unit stays a fragment (the registry gives it an `_n` suffix).
   */
  widen(address, quote, result) {
    const bu = this.A.byAddress.get(address.replace(/_\d+$/, ''))
    if (!bu || this.key(quote) !== bu.key || !result.pieces.some(p => !p.whole)) return result
    const pieces = result.pieces.map(p => (p.whole ? p : { unit: p.unit, text: this.B.byAddress.get(p.unit).text, whole: true }))
    return { ...result, pieces, widened: true }
  }

  locateExact(address, quote) {
    const unitAddress = address.replace(/_\d+$/, '')
    const bu = this.A.byAddress.get(unitAddress)
    if (!bu) return { status: 'unresolved', pieces: [], note: `基础树里没有地址 ${unitAddress}` }
    const kq = this.key(quote)
    if (!kq) return { status: 'unresolved', pieces: [], note: '引用文字为空' }
    const note = bu.key.includes(kq) ? undefined : '基础库的引用文字不在基础树该地址的原文里'
    const expectedBlock = this.expected(bu)
    const pair = this.unitPairs.get(bu.address)

    if (pair?.exact) return { status: kq === bu.key ? 'exact' : 'fragment', pieces: [this.piece(pair.unit, kq)], note }
    // A whole-unit quote that is just a number (or X*0.96) and a substring of the paired unit was edited, not extended.
    const editedNumber = kq === bu.key && /^[-+]?\d+(?:\.\d+)?%?$|^X(?:\*\d+(?:\.\d+)?)?$/.test(kq)
    if (pair?.unit.key.includes(kq) && !editedNumber) return { status: 'contained', pieces: [this.piece(pair.unit, kq)], note }

    const split = this.findSplit(kq, expectedBlock)
    if (split) return { status: 'split', pieces: split, note }

    // Only a part of the base unit is quoted and the paired unit lacks it: the cells of this block may
    // have been split, so look for the one unit of the paired block that holds the quote.
    const bp = this.blockPairs.get(bu.block)
    if (pair && kq !== bu.key && bp && kq.length >= 4) {
      const inBlock = this.B.blocks[bp.target].units.filter(u => u.key.includes(kq))
      if (inBlock.length === 1) return { status: 'contained', pieces: [this.piece(inBlock[0], kq)], note: '同一块内的单元被合并/拆分' }
    }

    if (pair) {
      const tu = pair.unit
      if (stripNumbering(bu.key) === stripNumbering(tu.key)) {
        return { status: 'renumbered', pieces: [{ unit: tu.address, text: tu.text, whole: true }], note: `只有序号不同：「${bu.text.trim().slice(0, 20)}」→「${tu.text.trim().slice(0, 20)}」` }
      }
      if (Math.max(bu.key.length, tu.key.length) <= SHORT || similarity(bu.key, tu.key) >= 0.5) {
        return { status: 'changed', pieces: [{ unit: tu.address, text: tu.text, whole: true }], note: `原文已变：「${bu.text.trim()}」→「${tu.text.trim()}」` }
      }
    }

    // Unpaired unit of a paired block (cells merged or split): the one cell of that block holding the quote.
    if (!pair && bp && kq.length >= 4) {
      const inBlock = this.B.blocks[bp.target].units.filter(u => u.key.includes(kq))
      if (inBlock.length === 1) return { status: 'contained', pieces: [this.piece(inBlock[0], kq)], note: '同一块内的单元被合并/拆分' }
    }

    if (kq.length >= 10) {
      const hits = this.B.units.filter(u => u.key.includes(kq))
      const near = hits.map(u => ({ u, distance: Math.abs(u.block - expectedBlock) })).sort((x, y) => x.distance - y.distance)
      if (near.length && (near.length === 1 || near[0].distance < near[1].distance)) {
        return { status: 'searched', pieces: [this.piece(near[0].u, kq)], note: `无对齐，按文字在目标树中唯一/最近处找到${near.length > 1 ? `（另有 ${near.length - 1} 处相同文字）` : ''}` }
      }
      if (near.length > 1) return { status: 'unresolved', pieces: [], note: `文字在目标树中出现 ${near.length} 处且距离相同：${near.map(h => h.u.address).join('、')}` }
    }

    // Last resort for whole-unit quotes: one clearly most similar unit (reworded, re-bracketed...).
    if (kq === bu.key && kq.length >= 12) {
      const ranked = this.B.units.filter(u => u.key.length >= 12).map(u => ({ u, s: similarity(bu.key, u.key) })).sort((x, y) => y.s - x.s)
      if (ranked[0]?.s >= 0.75 && (ranked[1]?.s ?? 0) < ranked[0].s - 0.05) {
        const tu = ranked[0].u
        return { status: 'similar', pieces: [{ unit: tu.address, text: tu.text, whole: true }], note: `无对齐，文字相似度 ${ranked[0].s.toFixed(2)}：「${bu.text.trim()}」→「${tu.text.trim()}」` }
      }
    }
    return { status: 'unresolved', pieces: [], note: pair ? `对齐到 ${pair.unit.address}，但文字差异过大：「${pair.unit.text.trim().slice(0, 40)}」` : '目标树里找不到这段文字' }
  }

  /**
   * Re-write a base string (a formula or a quoted `original`) as it reads in the target scheme.
   * Returns the target wording, or null when the sentence is not in the target scheme.
   */
  retarget(text) {
    const kq = this.key(text)
    if (!kq) return null
    // The same sentence can occur several times (a formula and its worked example); wording that
    // differs only in whitespace is the same wording. The first occurrence in reading order is used.
    let first = null
    for (const u of this.B.units) {
      const at = u.key.indexOf(kq)
      if (at >= 0) { first = excerpt(u, at, kq.length); break }
    }
    if (first === null) {
      const span = this.findSplit(kq, 0)
      if (!span) return null
      first = span.map(p => p.text).join('')
    }
    return /\s/.test(text) ? first : first.replace(/\s+/g, '')
  }

  /** Section label of a target address. */
  sectionOf(address) {
    return this.sections[Number(/^b(\d+)/.exec(address)[1])]
  }
}

/**
 * Turn the pieces found for many base ids into the target `sourceBlocks` registry.
 * Pieces at one address that are contained in another are merged; distinct fragments of one
 * unit get `_1`, `_2`, … suffixes in reading order; the bare address is only used for the whole unit.
 * @param results Map<baseId, {status, pieces}>
 * @returns {{ids: Map<baseId, string[]>, blocks: {id: string, unit: string, text: string}[]}}
 */
export function registerPieces(results, relocator) {
  const byUnit = new Map() // unit address → [{text, norm, baseIds}]
  for (const [baseId, { pieces }] of results) {
    for (const piece of pieces) {
      const list = byUnit.get(piece.unit) ?? []
      const norm = relocator.key(piece.text)
      let entry = list.find(e => e.norm === norm)
      if (!entry) { entry = { text: piece.text, norm, baseIds: new Set() }; list.push(entry) }
      entry.baseIds.add(baseId)
      byUnit.set(piece.unit, list)
    }
  }
  const ids = new Map(), blocks = []
  for (const [unit, list] of byUnit) {
    // A piece that is part of a longer piece of the same unit is merged into it.
    const kept = list.filter(e => !list.some(o => o !== e && o.norm.length > e.norm.length && o.norm.includes(e.norm)))
    const owned = new Map(kept.map(k => [k, new Set()]))
    for (const e of list) for (const baseId of e.baseIds) owned.get(kept.find(o => o.norm.includes(e.norm))).add(baseId)
    const tu = relocator.B.byAddress.get(unit)
    kept.sort((x, y) => tu.key.indexOf(x.norm) - tu.key.indexOf(y.norm))
    kept.forEach((e, k) => {
      // The bare address means the whole unit (tests/library: a source block without `_n` equals its whole cell);
      // every fragment carries a suffix, the first one included.
      const id = k === 0 && e.norm === tu.key ? unit : `${unit}_${k + 1}`
      blocks.push({ id, unit, text: e.text })
      for (const baseId of owned.get(e)) ids.set(baseId, [...(ids.get(baseId) ?? []), id])
    })
  }
  // A base id that was cited with several pieces keeps them in reading order.
  for (const [baseId, list] of ids) ids.set(baseId, [...new Set(list)].sort(compareAddress))
  return { ids, blocks }
}

/** Order addresses by block, then by cell/item, then by fragment suffix. */
export function compareAddress(a, b) {
  const parse = id => { const m = /^b(\d+)(?:r(\d+)c(\d+)|i(\d+))?(?:_(\d+))?$/.exec(id); return m ? [Number(m[1]), Number(m[2] ?? m[4] ?? -1), Number(m[3] ?? -1), Number(m[5] ?? 1)] : [Infinity, 0, 0, 0] }
  const pa = parse(a), pb = parse(b)
  for (let i = 0; i < 4; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i]
  return 0
}
