/** Milliseconds since `active` turned true, re-rendering once a second while it stays true (F4.3). 0 when inactive. */
import { useEffect, useState } from 'react'

export function useElapsed(active: boolean): number {
  const [start, setStart] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) { setStart(null); return }
    const began = Date.now()
    setStart(began)
    setNow(began)
    const timer = window.setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { window.clearInterval(timer) }
  }, [active])
  return active && start !== null ? Math.max(0, now - start) : 0
}
