/** Decorative occupant for the 数据分析 sidebar entry. */
import { IconGaugeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render a gauge at the size the sidebar asks for. The sidebar owns the
 * accessible label. Distinct from the 指标库 cylinder and the 数据源 glyph.
 * @param props - the sidebar's icon share.
 * @returns decorative icon.
 */
export function AnalysisIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconGaugeOutlineRegular size={size} />
}
