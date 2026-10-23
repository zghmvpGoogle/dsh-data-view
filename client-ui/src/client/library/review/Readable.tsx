/** Inline Chinese for draft text, with leftover identifiers weakened. */
import { IdText } from '../common/ui.tsx'
import { readablePieces } from './humanize.ts'

/**
 * Render draft or suggestion text. English terms become Chinese; unknown ids stay copyable.
 * @param props.text - the stored sentence.
 * @param props.nameOf - library id to display name.
 * @returns the runs.
 */
export function Readable({ text, nameOf }: { text: string; nameOf?: (id: string) => string }) {
  const pieces = readablePieces(text, nameOf ?? (id => id))
  if (pieces.length === 0) return null
  return (
    <>
      {pieces.map((piece, index) => piece.kind === 'id'
        ? <IdText key={index} value={piece.value} />
        : <span key={index}>{piece.text}</span>)}
    </>
  )
}
