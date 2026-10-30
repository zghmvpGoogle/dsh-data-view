// Repository files the product changes while it is used (field mappings, a new connection's mapping file) live in
// the runtime state directory instead (docs/review-2026-10-29.md §6.6): a file `<repo>/<rel>` is written to
// `<state>/repo/<rel>` and read from there first, so the repository keeps the committed file and `git status` stays
// clean. The tools plugin turns the overlay on with the library host's state directory; without it (tests that set
// up their own services) files are read and written in place.
import { existsSync, readdirSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

let overlay: { repoRoot: string; dir: string } | null = null

/** Point the overlay at `<stateDir>/repo` for files of `repoRoot` (null turns it off). */
export function useStateOverlay(next: { repoRoot: string; stateDir: string } | null): void {
  overlay = next ? { repoRoot: next.repoRoot, dir: join(next.stateDir, 'repo') } : null
}

function overlayOf(file: string): string | null {
  if (!overlay) return null
  const rel = relative(overlay.repoRoot, file)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return join(overlay.dir, rel)
}

/** The file to read for a repository file: the state copy when there is one. */
export function readPath(file: string): string {
  const copy = overlayOf(file)
  return copy && existsSync(copy) ? copy : file
}

/** The file to write for a repository file: its state copy when the overlay is on. */
export function writePath(file: string): string {
  return overlayOf(file) ?? file
}

/** Does the repository file exist, here or as a state copy? */
export function existsInRepo(file: string): boolean {
  return existsSync(readPath(file))
}

/** File names in a repository directory, with the ones only the state copy has. */
export function listRepoDir(dir: string): string[] {
  const names = new Set<string>()
  for (const at of [dir, overlayOf(dir)]) if (at && existsSync(at)) for (const name of readdirSync(at)) names.add(name)
  return [...names]
}
