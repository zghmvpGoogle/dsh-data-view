/**
 * Session-header action naming the scheme version the conversation's numbers
 * bind to, read from the Host's `dsaLibrary` Remote; it opens the metric
 * library. A provisional library (decisions made by the assistant on the
 * user's authorization) carries a 代确认 badge.
 */
import { IconDatabaseOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { WorkbenchInjected } from '../contract.ts'
import type { NS } from '../locales.ts'
import { useCached } from '../library/data/cache.ts'
import { pickVersion } from '../library/data/useLibrary.ts'
import { libraryRemote, type LibrarySummary } from '../remote.ts'
import css from './SchemeChip.module.css'

/** Props of the header chip. */
export type SchemeChipProps = PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<typeof NS>
  & InjectFace<WorkbenchInjected>

/**
 * Render the scheme chip.
 * @param props - copy and workbench navigation.
 * @returns the header chip.
 */
export function SchemeChip({ t, openLibrary }: SchemeChipProps) {
  const list = useCached<LibrarySummary[]>('list', () => libraryRemote().list())
  const version = list.data ? pickVersion(list.data, '') : undefined
  const label = version?.label ?? (list.error ? t('chip.unavailable') : t('chip.loading'))
  const chip = (
    <button type="button" className={css.chip} onClick={() => { openLibrary() }} data-version={version?.versionId}>
      <IconDatabaseOutlineRegular size={14} />
      <span className={css.label}>{label}</span>
      {version?.provisional ? <span className={css.badge} data-testid="dsa-provisional-badge">{t('chip.provisional')}</span> : null}
    </button>
  )
  return (
    <Tooltip label={version?.provisional ? t('chip.provisionalTip') : t('chip.open')} side="bottom" portal>
      {chip}
    </Tooltip>
  )
}
