/**
 * Bundled skills of the data-analyst workbench, registered through `ctx.skills.registerProvider` as one provider.
 * Each skill is a SKILL.md under assets/<id>/; the id is the skill name and the slash command (`/scheme-import`),
 * the Chinese title leads the description. The persona in @dsa/bundle tells the model which one to load first.
 * @module @dsa/skills
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { BUNDLED_SKILL_RANK } from '@deepseek-ai/dsh-skill'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { loadCandidates, skillProvider } from './catalog.ts'

export const name = 'dsa-skills'
export const inject = ['skills']

export { PROVIDER, SKILL_IDS, loadCandidates, skillProvider } from './catalog.ts'
export { parseSkill } from './parse.ts'

/** The reply mode the tools register (@dsa/tools replyMode): the cite-only `answer` card by default, v1 with DSA_REPLY=render. */
export function replyMode(env: Readonly<Record<string, string | undefined>> = process.env): 'render' | 'answer' {
  return env.DSA_REPLY === 'render' ? 'render' : 'answer'
}

/**
 * Register the bundled skills. In the `answer` reply mode the skills under assets-answer/ replace their namesakes and
 * assets-answer/persona.md replaces the persona prefix of bundle/cordis.patch.yml, so the model is told about the
 * tools it has.
 * @param ctx - Context carrying the skill registry.
 */
export function apply(ctx: Context): void {
  const overlay = replyMode() === 'answer' ? fileURLToPath(new URL('../assets-answer/', import.meta.url)) : undefined
  const provider = skillProvider(loadCandidates(fileURLToPath(new URL('../assets/', import.meta.url)), BUNDLED_SKILL_RANK, overlay))
  ctx.skills.registerProvider(() => provider)
  if (overlay === undefined) return
  const persona = readFileSync(join(overlay, 'persona.md'), 'utf8').trim()
  ctx.on('system-prompt/assemble', (assembly, _context, next) => {
    for (const section of assembly.sections) if (section.name === PERSONA_PREFIX_SECTION) section.text = persona
    return next()
  })
}
