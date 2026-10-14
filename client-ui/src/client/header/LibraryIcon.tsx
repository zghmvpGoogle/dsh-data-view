/** Decorative occupant for the 指标库 sidebar entry. */
import { IconDatabaseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the database glyph at the size the sidebar asks for; the sidebar owns
 * the accessible label.
 * @param props - the sidebar's icon share.
 * @returns decorative icon.
 */
export function LibraryIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconDatabaseOutlineRegular size={size} />
}
