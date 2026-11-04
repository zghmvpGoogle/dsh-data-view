/**
 * Long waits say how long and what is running (docs/foundation-plan.md F4.3): after 2 seconds a computation or a
 * fetch shows 已用 N 秒 and its phase. Pure; `useElapsed` (parts/use-elapsed.ts) ticks the clock.
 */

/** Below this a wait shows no timer: most calls finish sooner and a flashing counter is noise. */
export const ELAPSED_AFTER_MS = 2000

/** 12 秒, or 1 分 5 秒 from a minute on. */
export function secondsText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`
}

/**
 * The wait line.
 * @param ms - time since the wait began.
 * @param phase - what is running, e.g. 正在取数和计算; omitted for a bare timer.
 * @returns 正在取数和计算，已用 5 秒; null under {@link ELAPSED_AFTER_MS}.
 */
export function elapsedText(ms: number, phase?: string): string | null {
  if (!Number.isFinite(ms) || ms < ELAPSED_AFTER_MS) return null
  return phase ? `${phase}，已用 ${secondsText(ms)}` : `已用 ${secondsText(ms)}`
}

/**
 * The phase of a 考核结果 computation: a warehouse run reads the data source first, the sample city only computes.
 * The Remote call does both in one step, so the page names both rather than guessing which one is running.
 */
export function computePhase(source: 'sample' | 'warehouse' | null | undefined): string {
  return source === 'sample' ? '正在计算' : '正在取数和计算'
}
