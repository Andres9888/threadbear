// Whether what started a thread is outside content's: a tool, or an email
// the runner acted on. Pure and shared: the runner's own check of a thread
// and all it came from (memory-vault.ts threadTaint) and Convex's of a
// thread's row (convex/archiveGuard.ts askerMay).
export function startedFromOutside(by: { kind: string; label?: string }): boolean {
  return by.kind === 'tool' || (by.kind === 'runner' && by.label === 'Email');
}
