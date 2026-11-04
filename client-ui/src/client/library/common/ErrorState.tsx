/**
 * One error state for every page (docs/foundation-plan.md F1.3, F4.1): a Chinese reason that says where to fix it,
 * one action button, and the original message folded under 技术细节. Never the raw message as the main line.
 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { classifyFetchError, FETCH_ACTION_LABEL, type FetchAction } from '@dsa/fixtures'
import { errorAction, type ErrorActions } from './error-action.ts'
import { openDataSources, openMappingsPage } from '../measures/ask.ts'
import css from './ui.module.css'

function perform(action: FetchAction, actions: ErrorActions): void {
  if (action === 'datasources') {
    try { openDataSources() } catch { actions.retry?.() }
  } else if (action === 'mappings') {
    if (actions.openMappings) actions.openMappings()
    else try { openMappingsPage() } catch { actions.retry?.() }
  }
  else actions.retry?.()
}

/**
 * Render an error with its reason and next step.
 * @param props.error - anything thrown; read by `classifyFetchError`.
 * @param props.title - what failed, e.g. 考核结果没有算出来; the reason follows it.
 * @param props.actions - retry and navigation the page offers.
 */
export function ErrorState({ error, title, actions }: { error: unknown; title?: string; actions: ErrorActions }) {
  const known = classifyFetchError(error)
  const action = errorAction(known, actions)
  const secondRetry = action !== 'retry' && actions.retry !== undefined
  return (
    <div className={css.errorState} role="alert" data-error-code={known.code}>
      <p className={css.errorReason}>{title ? `${title}：` : ''}{known.reason}</p>
      <div className={css.errorActions}>
        {action ? <Button size="sm" onClick={() => { perform(action, actions) }}>{FETCH_ACTION_LABEL[action]}</Button> : null}
        {secondRetry ? <Button size="sm" variant="ghost" onClick={() => { actions.retry?.() }}>{FETCH_ACTION_LABEL.retry}</Button> : null}
      </div>
      {known.detail ? (
        <details className={css.errorDetail}>
          <summary>技术细节</summary>
          <code>{known.detail}</code>
        </details>
      ) : null}
    </div>
  )
}
