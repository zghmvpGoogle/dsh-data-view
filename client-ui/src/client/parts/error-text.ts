/**
 * A thrown error as one line for the page body (docs/foundation-plan.md F4.1). Fetch errors read through the F1.3
 * table (`classifyFetchError`); a Chinese message from the host is shown as it is; anything else (English, a stack, a
 * file path) becomes 出错了 and the original goes to 技术细节 / the tooltip, never the main line.
 * Every page that shows an error writes it through here (`tests/client/error-text.test.mjs` scans for `.message`).
 */
import { classifyFetchError } from '@dsa/fixtures'

const CJK = /[一-鿿]/
/** Text that is not for a user: a file path, a stack frame, an English error class. */
const INTERNAL = /(?:^|[\s(（"'])(?:\/|[A-Za-z]:\\)[^\s]*\.(?:json|ts|tsx|mjs|js|sql|db|yml|yaml)\b|\n\s+at\s|\b[A-Z][a-zA-Z]*Error\b|\bat [\w.]+ \(/

const MAX = 160

/** The original message of anything thrown, trimmed; '' when there is none. */
export function errorDetail(error: unknown): string {
  if (error instanceof Error) return error.message.trim()
  if (typeof error === 'string') return error.trim()
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') return String((error as { message: string }).message).trim()
  return ''
}

/**
 * One Chinese line for an error.
 * @param error - anything thrown, or a message.
 * @param fallback - the line when the message is not fit to show (default 出错了，请重试).
 */
export function errorText(error: unknown, fallback = '出错了，请重试'): string {
  const detail = errorDetail(error)
  if (!detail) return fallback
  const known = classifyFetchError(detail)
  if (known.code !== 'unknown') return known.reason
  if (!CJK.test(detail) || INTERNAL.test(detail)) return fallback
  const line = detail.split('\n')[0]!.trim()
  return Array.from(line).length > MAX ? `${Array.from(line).slice(0, MAX).join('')}…` : line
}

/** `title` for an element showing `errorText`: the original message when it differs, for 技术细节 on hover. */
export function errorTitle(error: unknown): string | undefined {
  const detail = errorDetail(error)
  return detail && detail !== errorText(error) ? detail : undefined
}
