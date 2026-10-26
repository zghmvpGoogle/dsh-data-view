// A stand-in for the dsh plugin context: records the guard, the hooks and the proposal reviewer the guards plugin
// registers, so tests drive them the way dsh would without starting a host.
import { store } from './helpers.mjs'

export function fakeContext({ libraryStore = store, mappings } = {}) {
  const hooks = {}
  const reviewers = []
  let guard
  const ctx = {
    tools: { guard: fn => { guard = fn; return () => {} } },
    on: (event, fn) => { (hooks[event] ??= []).push(fn); return () => {} },
    effect: fn => { fn(); return () => {} },
    dsaLibrary: { store: libraryStore, proposalService: { addReviewer: fn => { reviewers.push(fn); return () => {} } }, ...(mappings ? { mappings } : {}) },
  }
  /** Run the post-execute hooks like dsh's waterfall: the first that decides wins, otherwise accept. */
  const postExecute = async (exec, result) => {
    const run = async i => (i < (hooks['tools/post-execute'] ?? []).length ? hooks['tools/post-execute'][i](exec, result, () => run(i + 1)) : { kind: 'accept' })
    return run(0)
  }
  return { ctx, hooks, reviewers, postExecute, get guard() { return guard } }
}
