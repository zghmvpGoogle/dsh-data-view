/**
 * Mock Host tools for the data-analyst workbench prototype.
 * Every tool from design doc §3.2 now has a real implementation in `@dsa/tools`, including `metric_update`
 * (aliases, notes and displayName, written to the annotation file; 口径 fields stay refused by `@dsa/guards`).
 * This package registers nothing. It stays so a profile can keep loading `@dsa/mock-tools` without a config change.
 * @module @dsa/mock-tools
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'

export const name = 'dsa-mock-tools'
export const inject = ['tools']

/**
 * Register mock tools that have no real implementation yet. There are none.
 * @param ctx - Host plugin context. `tools` is injected so this plugin still loads after the tool registry.
 */
export function apply(ctx: Context): void {
  // Intentionally empty: do not register names @dsa/tools owns.
  void ctx.tools
}
