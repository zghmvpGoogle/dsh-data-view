/**
 * Card prose with paths and internal ids lifted into `IdText` after a Chinese name.
 */
import { IdText } from '../library/common/ui.tsx'
import { segmentReadable } from './readable.ts'

/**
 * Render a sentence. Identifiers are copyable and are not the main text.
 * @param props.text - the tool's string.
 * @param props.names - object id → Chinese name, when the library is loaded.
 * @returns the sentence.
 */
export function ReadableText({ text, names }: { text: string; names?: ReadonlyMap<string, string> | undefined }) {
  const parts = segmentReadable(text, names ?? new Map())
  return (
    <>
      {parts.map((part, index) => part.kind === 'text' ? <span key={index}>{part.text}</span> : (
        <span key={index}>
          {index > 0 ? ' ' : null}
          {part.label ? <span>{part.label} </span> : null}
          <IdText value={part.value} {...(part.label ? { label: part.label } : {})} />
        </span>
      ))}
    </>
  )
}
