/**
 * Which host tools a workbench conversation sees (answer mode). Every model call re-reads every tool
 * declaration, about 59K characters for the 56 tools of the web profile, so tools an analyst question never uses
 * stay out of the request:
 * - HIDDEN: the host's development tools (workflows, goals, plans, web) are never offered;
 * - SHELL, ADMIN and DELEGATE: the shell tools, the tools that write the library or a mapping, and the sub-agent
 *   tools are offered once a skill that runs them is loaded (UNLOCKS). The host adds them to the request then
 *   (a tool-addition message), so the history before stays cached.
 * - SETTLE: publishing a settlement is offered once a draft exists (settlement_create ran, AFTER_TOOL) or a skill
 *   that publishes is loaded; settlement_create itself is always offered, so “出本月结算” needs no skill.
 */

/** Never offered in a workbench conversation. */
export const HIDDEN = [
  'workflow', 'subagent_fork', 'send_message', 'interrupt_agent',
  'create_goal', 'get_goal', 'update_goal', 'todo_write', 'exit_plan_mode', 'present',
  'working_directory', 'web_search', 'web_fetch', 'read_image',
] as const

/** Shell and file tools: only the skills that run a command (node scripts/…, npm test) or edit a file. */
export const SHELL = ['bash', 'edit', 'write', 'glob', 'grep', 'job_output', 'job_kill', 'job_list'] as const

/** Tools that change the library, a decision or a mapping. metric_compute and assessment_run stay here so an ordinary question does not see them until a skill that runs them is loaded. */
export const ADMIN = [
  'decision_propose', 'decision_apply', 'metric_update', 'mapping_propose', 'mapping_save', 'scheme_import', 'metric_compute',
  'assessment_run',
  'scheme_build',
] as const

/** Publishing a settlement: after a draft is made. */
export const SETTLE = ['settlement_publish'] as const

/** Sub-agent tools: offered once scheme-build is loaded, so one conversation can build several cities. */
export const DELEGATE = ['subagent', 'list_agents'] as const

export type Gate = 'shell' | 'admin' | 'settle' | 'delegate'

/** The gate a tool opens once it ran in the conversation. */
export const AFTER_TOOL: Readonly<Record<string, Gate>> = { settlement_create: 'settle' }

/** The gates each skill opens (skills/assets-answer/<id>/SKILL.md names the tools it runs). */
export const UNLOCKS: Readonly<Record<string, readonly Gate[]>> = {
  'decision-feedback': ['admin'],
  'metric-change': ['admin'],
  'mapping-verify': ['admin'],
  reconcile: ['admin', 'settle'],
  'issue-triage': ['admin', 'shell'],
  'scheme-import': ['admin', 'shell'],
  'scheme-build': ['admin', 'delegate'],
  'monthly-migration': ['admin', 'shell'],
}

/** The host side the gates need: the tools a conversation sees and a per-conversation mask. */
export interface GateHost<A> {
  /** Names of the tools the conversation sees now. */
  names(agent: A): Iterable<string>
  /** Hide these tools from the conversation; the returned function shows them again. */
  deny(agent: A, names: readonly string[]): () => void
}

/** Per-conversation masks: hide on creation, open a gate when a skill that needs it is loaded. */
export function toolGates<A extends object>(host: GateHost<A>) {
  const open = new WeakMap<A, Partial<Record<Gate, () => void>>>()
  const lift = (agent: A, gates: readonly Gate[]): Gate[] => {
    const lifts = open.get(agent)
    if (!lifts) return []
    const opened: Gate[] = []
    for (const gate of gates) {
      const undo = lifts[gate]
      if (!undo) continue
      undo()
      delete lifts[gate]
      opened.push(gate)
    }
    return opened
  }
  const mask = (agent: A, names: readonly string[]) => {
    const known = new Set(host.names(agent))
    const present = names.filter(name => known.has(name))
    // the host refuses an unknown name, and a profile without these tools has nothing to hide
    return present.length ? host.deny(agent, present) : undefined
  }
  return {
    created(agent: A): void {
      mask(agent, HIDDEN)
      const lifts: Partial<Record<Gate, () => void>> = {}
      const shell = mask(agent, SHELL)
      const admin = mask(agent, ADMIN)
      const settle = mask(agent, SETTLE)
      const delegate = mask(agent, DELEGATE)
      if (shell) lifts.shell = shell
      if (admin) lifts.admin = admin
      if (settle) lifts.settle = settle
      if (delegate) lifts.delegate = delegate
      open.set(agent, lifts)
    },
    /** A skill was loaded: offer the tools it runs from the next model call on. */
    skillLoaded(agent: A, skill: string): Gate[] {
      return lift(agent, UNLOCKS[skill] ?? [])
    },
    /** A tool ran: offer the tools that follow it (AFTER_TOOL). */
    toolRan(agent: A, tool: string): Gate[] {
      const gate = AFTER_TOOL[tool]
      return gate ? lift(agent, [gate]) : []
    },
  }
}
