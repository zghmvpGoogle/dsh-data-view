/**
 * Bundled skills of the data-analyst workbench, registered through `ctx.skills.registerProvider` as one provider.
 * Each skill is a SKILL.md under assets/<id>/; the id is the skill name and the slash command (`/scheme-import`),
 * the Chinese title leads the description. The persona in @dsa/bundle tells the model which one to load first.
 * @module @dsa/skills
 */
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { BUNDLED_SKILL_RANK } from '@deepseek-ai/dsh-skill'
import { loadCandidates, skillProvider } from './catalog.ts'

export const name = 'dsa-skills'
export const inject = ['skills']

export { PROVIDER, SKILL_IDS, loadCandidates, skillProvider } from './catalog.ts'
export { parseSkill } from './parse.ts'

/**
 * Register the bundled skills.
 * @param ctx - Context carrying the skill registry.
 */
export function apply(ctx: Context): void {
  const provider = skillProvider(loadCandidates(fileURLToPath(new URL('../assets/', import.meta.url)), BUNDLED_SKILL_RANK))
  ctx.skills.registerProvider(() => provider)
}
