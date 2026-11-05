// The skill provider over assets/<id>/SKILL.md, free of runtime dsh imports so tests can drive it directly.
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import { parseSkill } from './parse.ts'

/** Skill ids in the order the persona lists them: 方案导入、疑点处理、映射验证、对账、口径变更、日常分析、决策反馈、月度迁移、站点诊断、读方案建库. */
export const SKILL_IDS = ['scheme-import', 'issue-triage', 'mapping-verify', 'reconcile', 'metric-change', 'daily-analysis', 'decision-feedback', 'monthly-migration', 'station-diagnose', 'scheme-build'] as const

/** Provider name in the `ctx.skills` registry. */
export const PROVIDER = 'dsa-skills'

/**
 * Read the skills under `assetRoot` into catalog candidates (both the model and the user may invoke them).
 * @param assetRoot - directory holding one folder per skill id.
 * @param rank - provider rank; the bundled rank of dsh.
 * @param overlay - a directory whose `<id>/SKILL.md` replaces the one under `assetRoot` (the `answer` reply mode).
 * @throws when a file is unreadable, malformed, or its name differs from its folder.
 */
export function loadCandidates(assetRoot: string, rank: number, overlay?: string): SkillCandidate[] {
  return SKILL_IDS.map((id) => {
    const replaced = overlay !== undefined && existsSync(join(overlay, id, 'SKILL.md'))
    const directory = join(replaced ? overlay : assetRoot, id)
    const path = join(directory, 'SKILL.md')
    const skill = parseSkill(readFileSync(path, 'utf8'), path)
    if (skill.name !== id) throw new Error(`dsa-skills: ${path} is named "${skill.name}", expected "${id}"`)
    return {
      name: id, description: skill.description,
      invocation: { modelInvocable: true, userInvocable: true },
      provider: PROVIDER, source: 'bundled', rank,
      resourceBase: { kind: 'directory', path: directory.split(sep).join('/') }, locator: path,
    }
  })
}

/** The provider that lists the candidates and loads a skill's body on demand. */
export function skillProvider(candidates: readonly SkillCandidate[]): SkillProvider {
  return {
    name: PROVIDER,
    list: () => Promise.resolve(candidates),
    async get(candidate, options) {
      const { rank: _rank, locator, ...summary } = candidate
      const raw = await readFile(locator as string, { encoding: 'utf8', signal: options.signal })
      return { ...summary, content: parseSkill(raw, locator as string).content }
    },
  }
}
