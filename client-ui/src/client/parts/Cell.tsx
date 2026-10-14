/** Table cell renderer shared by the detail table and the compact previews. */
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CellValue, TaggedNumber, TraceRecord } from '@dsa/fixtures'
import type { DsaT } from '../contract.ts'
import { TaggedValue } from './TaggedValue.tsx'

/**
 * Narrow a cell to a tagged number.
 * @param value - one table cell.
 * @returns whether the cell is a tagged number.
 */
export function isTagged(value: CellValue | undefined): value is TaggedNumber {
  return typeof value === 'object' && value !== null && 'tag' in value && 'v' in value
}

/**
 * Sortable key of one cell.
 * @param value - one table cell.
 * @returns a number for tagged numbers, text otherwise.
 */
export function sortKey(value: CellValue | undefined): number | string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  if (isTagged(value)) return value.v
  return value.text
}

/**
 * Render one cell.
 * @param props.value - cell value.
 * @param props.traces - traces carried by the result.
 * @param props.openTrace - opens one trace.
 * @param props.t - workbench copy.
 * @returns the cell content.
 */
export function Cell({ value, traces, openTrace, t }: {
  value: CellValue | undefined
  traces: Readonly<Record<string, TraceRecord>>
  openTrace: (trace: TraceRecord) => void
  t: DsaT
}) {
  if (value === undefined) return null
  if (typeof value === 'string') return <>{value}</>
  if (isTagged(value)) return <TaggedValue value={value} traces={traces} openTrace={openTrace} t={t} />
  const tone = value.status === 'ok' ? 'success' : value.status === 'danger' ? 'danger' : value.status === 'warning' ? 'warning' : value.status === 'info' ? 'info' : 'neutral'
  return <Tag tone={tone}>{value.text}</Tag>
}
