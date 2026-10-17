// Frontmatter of a SKILL.md: `---`, `key: value` lines (values may be double-quoted), `---`, then the body.
// A tiny parser instead of a YAML dependency: the skills here only use single-line string fields.

/** A parsed skill file. */
export interface ParsedSkill { name: string; description: string; content: string }

/**
 * Parse a skill file.
 * @param raw - file text.
 * @param path - shown in error messages.
 * @throws when the frontmatter, name or description is missing or the name is not kebab-case ASCII.
 */
export function parseSkill(raw: string, path: string): ParsedSkill {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (frontmatter?.[1] === undefined) throw new Error(`dsa-skills: ${path} has no frontmatter`)
  const fields: Record<string, string> = {}
  for (const line of frontmatter[1].split(/\r?\n/u)) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/u.exec(line)
    if (!m) throw new Error(`dsa-skills: ${path} has an unreadable frontmatter line: ${line}`)
    const value = m[2]!.trim()
    fields[m[1]!] = /^"(.*)"$/u.test(value) ? value.slice(1, -1) : value
  }
  const { name, description } = fields
  if (!name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) throw new Error(`dsa-skills: ${path} needs a kebab-case ASCII name (got "${name ?? ''}")`)
  if (!description) throw new Error(`dsa-skills: ${path} has no description`)
  return { name, description, content: raw.slice(frontmatter[0].length).trim() }
}
