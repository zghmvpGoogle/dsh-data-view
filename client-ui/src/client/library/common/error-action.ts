/** The action an error state offers (docs/foundation-plan.md F1.3, F4.1); kept out of the component so it is tested. */
import type { FetchAction, FetchError } from '@dsa/fixtures'

/** Where the actions go; `retry` is the caller's; `mappings` opens 度量与映射 (the caller's, else the bound switch). */
export interface ErrorActions {
  readonly retry?: (() => void) | undefined
  readonly openMappings?: (() => void) | undefined
}

/**
 * The action a classified error offers on this page: its own when the page can perform it, else retry, else none.
 * @returns the action, or null when the page can do nothing about it.
 */
export function errorAction(error: FetchError, actions: ErrorActions): FetchAction | null {
  if (error.action === 'datasources') return 'datasources'
  if (error.action === 'mappings') return 'mappings'
  return actions.retry ? 'retry' : null
}

