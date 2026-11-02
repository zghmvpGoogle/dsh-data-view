// Turn a settled tool card into the right-hand preview. A render built from a
// free query has no engine run id; the table on the card is still the result.
import type { DsaMeta } from '@dsa/fixtures'
import type { BoardTarget, PreviewColumn } from './live.ts'

const LIVE = new Set(['metric_compute', 'score_compute', 'render'])

function cellText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (value && typeof value === 'object' && 'text' in value) {
    const text = (value as { text?: unknown }).text
    if (typeof text === 'string' || typeof text === 'number') return String(text)
  }
  return ''
}

function conclusionText(meta: Extract<DsaMeta, { kind: 'dsa/render' }>): string {
  const numbers = meta.conclusion.numbers
  return meta.conclusion.text.replace(/\{([^{}\s]+)\}/gu, (whole, key: string) => {
    const value = numbers[key]
    return value ? cellText(value) || whole : whole
  })
}

/**
 * The preview a live tool result should open, or null when this card is not a result table.
 * @param tool - wire tool name.
 * @param meta - settled card meta.
 */
export function previewFromMeta(tool: string, meta: DsaMeta): BoardTarget | null {
  if (!LIVE.has(tool)) return null
  if (meta.kind === 'dsa/step' && meta.runId) {
    return { runId: meta.runId, title: meta.summary || tool }
  }
  if (meta.kind !== 'dsa/render') return null
  const table = meta.evidence.find(item => item.type === 'table')
  const columns: PreviewColumn[] = table
    ? table.columns.map((column, index) => ({
      key: column.key || column.label || `c${index}`,
      label: column.label || column.key || `列${index + 1}`,
    }))
    : []
  const rows = table
    ? table.rows.slice(0, 40).map(row => {
      const out: Record<string, string> = {}
      for (const column of columns) out[column.key] = cellText(row[column.key])
      return out
    })
    : []
  const title = table?.title || meta.scheme || '结果'
  return {
    title,
    ...(meta.runId ? { runId: meta.runId } : {}),
    preview: { title, conclusion: conclusionText(meta), columns, rows },
  }
}

const opened = new Set<string>()
let pending: { id: string; open: () => void } | null = null
let timer: ReturnType<typeof setTimeout> | undefined

/**
 * Open the newest result once. Several historical cards mount together; only the last one in that burst opens.
 * @param callId - stable tool call id.
 * @param open - opens the preview.
 */
export function schedulePreview(callId: string, open: () => void): void {
  if (opened.has(callId)) return
  pending = { id: callId, open }
  if (timer !== undefined) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = undefined
    const next = pending
    pending = null
    if (!next || opened.has(next.id)) return
    opened.add(next.id)
    next.open()
  }, 400)
}
