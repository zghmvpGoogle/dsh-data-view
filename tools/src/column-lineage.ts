// Column lineage nodes a card carries itself (TableColumn.lineage = { node }), for columns no library object stands
// for: values a tool derives, model formulas, query columns, text columns, and the leaves under them (database field,
// official settlement file, scheme parameter). Library columns keep { versionId, id } and open dsaLibrary.lineage.
import type { ColumnFieldSource, ColumnFileSource, ColumnLineage, ColumnNode, ColumnNodeKind, ColumnRef, ColumnToken, LibraryLink } from '@dsa/fixtures'

export const KIND_LABEL: Record<ColumnNodeKind, string> = {
  derived: '工具计算', model: '模型计算', query: '查询列', field: '数据库字段', text: '文字列', official: '官方结算文件', scheme: '方案参数',
}

type Fact = { label: string; value: string }

/** Options shared by every node builder. */
export interface NodeOptions {
  unit?: string
  description?: string
  facts?: readonly Fact[]
}

function node(kind: ColumnNodeKind, name: string, options: NodeOptions, extra: Partial<ColumnNode> = {}): ColumnNode {
  return {
    kind, kindLabel: KIND_LABEL[kind], name,
    ...(options.unit ? { unit: options.unit } : {}),
    ...(options.description ? { description: options.description } : {}),
    facts: [...(options.facts ?? [])],
    ...extra,
  }
}

export function libraryLink(versionId: string, id: string): LibraryLink {
  return { versionId, id }
}

/** Another column of the same table. */
export function columnRef(key: string): ColumnRef {
  return { column: key }
}

/**
 * Formula tokens from a template: `{name}` becomes a reference, everything else plain text.
 * @param template - e.g. `差异 = {引擎值} − {官方值}`; the result is written on the left.
 * @param refs - what each `{name}` opens; the token text is the name.
 * @throws when a placeholder has no ref (a tool bug, never model input).
 */
export function formulaTokens(template: string, refs: Readonly<Record<string, ColumnRef>>): ColumnToken[] {
  const tokens: ColumnToken[] = []
  let last = 0
  for (const match of template.matchAll(/\{([^{}]+)\}/g)) {
    const name = match[1] as string
    const ref = refs[name]
    if (!ref) throw new Error(`formula ${template}: no ref for {${name}}`)
    const at = match.index ?? 0
    if (at > last) tokens.push({ text: template.slice(last, at) })
    tokens.push({ text: name, ref })
    last = at + match[0].length
  }
  if (last < template.length) tokens.push({ text: template.slice(last) })
  return tokens
}

/** A value a tool computes from other values: the formula is written in the tool, its references open further. */
export function derivedNode(name: string, template: string, refs: Readonly<Record<string, ColumnRef>>, options: NodeOptions = {}): ColumnNode {
  return node('derived', name, options, { formula: formulaTokens(template, refs) })
}

/** A column the model computed with a declared formula, checked against `rows` rows of the cited results. */
export function modelNode(name: string, formula: readonly ColumnToken[], verified: { rows: number; against: readonly string[] }, options: NodeOptions = {}): ColumnNode {
  return node('model', name, options, { formula: [...formula], verified: { rows: verified.rows, against: [...verified.against] } })
}

/** A text column: what it holds and how it is decided, never a formula. */
export function textNode(name: string, description: string, facts: readonly Fact[] = []): ColumnNode {
  return node('text', name, { description, facts })
}

/** A text column the model wrote itself. */
export function modelTextNode(name: string): ColumnNode {
  return textNode(name, '模型撰写，非计算结果。')
}

/** Leaf: a value read from a database table (or the sample city when `source.sample`). */
export function fieldNode(name: string, source: ColumnFieldSource, options: NodeOptions = {}): ColumnNode {
  return node('field', name, options, { source })
}

/** A query column: its expression over the fields it reads, or the whole query when it could not be broken down. */
export function queryNode(name: string, formula: readonly ColumnToken[] | null, source: ColumnFieldSource, options: NodeOptions = {}): ColumnNode {
  return node('query', name, options, formula ? { formula: [...formula], source } : { source, complex: true })
}

/** Leaf: a column of the official settlement file. */
export function officialNode(name: string, file: ColumnFileSource, options: NodeOptions = {}): ColumnNode {
  return node('official', name, options, { file })
}

/** Leaf: a parameter quoted from the scheme text. */
export function schemeNode(name: string, quote: string, options: NodeOptions = {}): ColumnNode {
  return node('scheme', name, options, { quote })
}

/**
 * A formula tail naming what each row of a table stands for (a different scoring rule per row), so the header still
 * leads to every rule: `；各行：{A}、{B}`.
 */
export function eachRow(each: Readonly<Record<string, ColumnRef>>): string {
  const names = Object.keys(each)
  return names.length ? `；各行：${names.map(name => `{${name}}`).join('、')}` : ''
}

/**
 * The effective weight of a scoring item (engine planWeights): the scheme weight after weight migration and the
 * new-station exemption.
 * @param rule - placeholder name of the item the weight belongs to (shown in the formula).
 * @param ref - what that placeholder opens: the scoring rule, or the table's 考核项 column.
 * @param each - for a table with a rule per row: each row's 考核项 name and its scoring rule.
 */
export function effectiveWeightNode(rule: string, ref: ColumnRef, each: Readonly<Record<string, ColumnRef>> = {}): ColumnNode {
  return derivedNode('权重', `有效权重 = {${rule}}的方案权重，经权重迁移、新开站免考调整${eachRow(each)}`, { [rule]: ref, ...each }, {
    description: '权重迁移（非 A 类站、开站不满 60 天、月中切换或替换站）：迁出项为 0，迁出的权重按比例加到迁入项。新开站 14 天内：免考项为 0，其余项按比例放大到权重合计。都不涉及时就是方案权重。调分、调级项没有权重。',
  })
}

/** A header's lineage for an inline node. */
export function inline(columnNode: ColumnNode): ColumnLineage {
  return { node: columnNode }
}

export function isLibraryLink(value: ColumnLineage | ColumnRef): value is LibraryLink {
  return 'id' in value && 'versionId' in value
}
