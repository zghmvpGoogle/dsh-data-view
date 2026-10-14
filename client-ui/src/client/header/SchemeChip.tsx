/**
 * Session-header action naming the scheme version and data batch the
 * conversation's numbers bind to; it opens the metric library.
 */
import { IconDatabaseOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { BATCH, SCHEME } from '@dsa/fixtures'
import type { WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import css from './SchemeChip.module.css'

/** Props of the header chip. */
export type SchemeChipProps = PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<typeof NS>
  & InjectFace<WorkbenchInjected>

/**
 * Render the scheme and batch chip.
 * @param props - copy and workbench navigation.
 * @returns the header chip.
 */
export function SchemeChip({ t, openLibrary }: SchemeChipProps) {
  return (
    <Tooltip label={t('chip.open')} side="bottom" portal>
      <button type="button" className={css.chip} onClick={() => { openLibrary() }}>
        <IconDatabaseOutlineRegular size={14} />
        <span className={css.label}>{t('chip.label', { version: SCHEME.versionLabel, batch: BATCH.id })}</span>
      </button>
    </Tooltip>
  )
}
