/**
 * Which versions 版本对比 and 版本影响 start from (docs/foundation-plan.md F2.6), and what they say when they cannot.
 * Pure, no I/O.
 */
import type { LibrarySummary } from '../../remote.ts'
import { errorText } from '../../parts/error-text.ts'

export const cityOf = (version: Pick<LibrarySummary, 'scope'>): string => version.scope.values.join('、')

/**
 * The version right before `version` for the same city (the latest earlier month). Undefined when the city has no
 * earlier month: the user picks, the page never defaults to another city.
 */
export function defaultFrom(versions: readonly LibrarySummary[], version: LibrarySummary): LibrarySummary | undefined {
  const city = cityOf(version)
  return versions
    .filter(item => item.versionId !== version.versionId && cityOf(item) === city && item.period < version.period)
    .sort((a, b) => b.period.localeCompare(a.period))[0]
}

/** What the page says while the pair is not ready: no earlier month of the city, or the same version twice. */
export function pairHint(input: { fromId: string; toId: string; target: LibrarySummary | undefined }): string | null {
  if (input.fromId && input.toId && input.fromId !== input.toId) return null
  if (!input.toId) return '请选择要看的方案版本（右边）。'
  if (!input.fromId) {
    const city = input.target ? cityOf(input.target) : ''
    return `${city ? `${city}没有` : '没有'}更早月份的方案版本，请在左边选一个版本来对比。`
  }
  return '两边是同一个版本，请在左边换一个。'
}

/** A failed comparison says the Remote's reason, not a generic line. */
export function compareErrorText(error: Error | null | undefined): string {
  const reason = errorText(error, '')
  return reason ? `对比失败：${reason}` : '对比失败，请重新选择版本再试。'
}
