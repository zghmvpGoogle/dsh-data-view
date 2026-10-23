/**
 * Header lineage of the card tables whose columns are fixed in the Client (版本对比, 提案修改表, 提案样例站点):
 * text columns say what they hold; the proposal's station columns open the library objects of the current version.
 */
import type { ColumnLineage, ColumnNode, ColumnRef } from '@dsa/fixtures'

function text(name: string, description: string): ColumnLineage {
  return { node: { kind: 'text', kindLabel: '文字列', name, description, facts: [] } }
}

function node(value: ColumnNode): ColumnRef {
  return { node: value }
}

/** 版本对比 (scheme_diff): 变化类型 / 对象 / 修改前 / 修改后. */
export const DIFF_COLUMNS: Readonly<Record<string, ColumnLineage>> = {
  type: text('变化类型', '这一处改动的种类：新增、删除、改阈值、改权重、改口径等，由两个版本的指标库逐个对象比较得出。'),
  target: text('对象', '改动的指标库对象（考核项、指标、度量、规则、参数）；名称取自后一个版本。'),
  before: text('修改前', '前一个版本里这一项的取值或写法。'),
  after: text('修改后', '后一个版本里这一项的取值或写法。'),
}

/** 提案修改表: 对象 / 字段 / 原值 → 新值. */
export const PATCH_COLUMNS: Readonly<Record<string, ColumnLineage>> = {
  object: text('对象', '提案要改的指标库对象；同一处修改涉及多个城市时合并成一行，悬停城市名可看名单。'),
  field: text('字段', '对象里被改的字段（阈值、权重、口径、决策取值等）。'),
  change: text('原值 → 新值', '箭头左边是现行库里的值，右边是提案通过后的值。'),
}

/**
 * 提案样例站点: 站点 / 总分 / 评级 / 奖金, each shown as 现行 → 按提案重算.
 * @param versionId - the current library version of the rows (the first city's when the proposal spans several).
 */
export function proposalStationColumns(versionId: string | undefined): Readonly<Record<string, ColumnLineage>> {
  const recomputed = (name: string): ColumnRef => node({
    kind: 'text', kindLabel: '文字列', name: `按提案重算的${name}`,
    description: `把提案的改动套到现行库上，用同一批输入重算得到的${name}；改了什么见上方修改表。`, facts: [],
  })
  const pair = (name: string, id: string): ColumnLineage => (versionId
    ? {
      node: {
        kind: 'derived', kindLabel: '工具计算', name,
        formula: [{ text: `${name}：` }, { text: `现行${name}`, ref: { versionId, id } }, { text: ' → ' }, { text: `按提案重算的${name}`, ref: recomputed(name) }],
        description: '前一个数是现行口径的结果，后一个数是按本提案改动后重算的结果，括号外的差值是两者之差。',
        facts: [],
      },
    }
    : text(name, `现行${name} → 按提案重算的${name}。`))
  return {
    station: versionId ? { versionId, id: 'station' } : text('站点', '受提案影响的样例站点。'),
    total: pair('总分', 'total'),
    grade: pair('评级', 'grade'),
    net: pair('奖金', 'bonus'),
  }
}
