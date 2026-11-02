/** The 结果 tab of the first version (page kind dsa-board), still in some saved layouts: one line on where results went. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { NS } from '../locales.ts'
import css from './ResultPanel.module.css'

export const LEGACY_BOARD_KIND = 'dsa-board'
export const LEGACY_BOARD_TYPE_ID = '@dsa/client-ui/board'

/** Render the notice. */
export function LegacyBoardPanel({ t }: PropsLocale<typeof NS>) {
  return <div className={css.empty}><span>{t('result.legacy')}</span></div>
}
