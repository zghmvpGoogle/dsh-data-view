/** Decorative occupant for the 数据源 sidebar entry. */
import { IconDataOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the data glyph (a database with a gear) at the size the sidebar asks
 * for. The sidebar owns the accessible label. Distinct from the 指标库 cylinder.
 * @param props - the sidebar's icon share.
 * @returns decorative icon.
 */
export function DataSourceIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconDataOutlineRegular size={size} />
}
