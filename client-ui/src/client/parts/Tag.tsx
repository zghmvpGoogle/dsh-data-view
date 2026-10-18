/**
 * Read-only capsule badge with the same tones as dsh's `Tag`, but AA-contrast text in both colour schemes: the
 * primitive draws amber and green text straight from the state fills (about 2:1 on white). Tones tint the
 * background and keep the text close to the primary label colour.
 */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import css from './Tag.module.css'

/** The tones of dsh's `Tag`. */
export type TagTone = 'outline' | 'solid' | 'neutral' | 'quiet' | 'success' | 'info' | 'warning' | 'danger'

/**
 * Render a tag.
 * @param props.tone - which palette to use (default `outline`).
 * @param props.className - extra class for layout placement.
 * @param props.children - the label.
 * @returns the tag element.
 */
export function Tag({ tone = 'outline', className, children }: { tone?: TagTone; className?: string | undefined; children?: ReactNode }) {
  return <span className={clsx(css.tag, className)} data-tone={tone}>{children}</span>
}
