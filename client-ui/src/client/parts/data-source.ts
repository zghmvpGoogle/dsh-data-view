/** Short tag and caution line for where a run's or a card's numbers came from. */
export interface DataSourceText {
  /** Tag text: 样例数据 / 合成数据 / 数仓数据 / 自定义数据. */
  tag: string
  /** One-line caution for footers. */
  note: string
}

/**
 * Describe a data source from a run's `source` and `label` (or a tool card's `dataSource` text).
 * @param source - `sample` | `warehouse` | `custom`, or null when only the label text is known.
 * @param label - the run label or data-source text, e.g. `合成数仓 · 广州 · 60 个站点`.
 * @returns tag and caution text.
 */
export function describeDataSource(source: string | null, label: string): DataSourceText {
  const kind = source ?? (/样例/.test(label) ? 'sample' : label ? 'warehouse' : 'custom')
  if (kind === 'sample') return { tag: '样例数据', note: '样例数据不是真实经营数据，数字只能当作假设' }
  if (kind === 'warehouse' && /合成/.test(label)) return { tag: '合成数据', note: '合成数仓数据不是真实经营数据，只用于测试和演示' }
  if (kind === 'warehouse') return { tag: '数仓数据', note: '数仓取数，口径按暂定决策，对账达标前不能用于结算' }
  return { tag: '自定义数据', note: '自定义输入的数据，数字只能当作假设' }
}
