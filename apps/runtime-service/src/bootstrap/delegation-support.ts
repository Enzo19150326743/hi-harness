/**
 * Confirmed post-turn delivery or wake-up capability for native subagents.
 * Runtime guidance reports only this capability and whether a wake-up guarantee exists;
 * delegating follows the tools available this turn and their permissions.
 */
export function delegationSupport(kind: string | undefined, reportsChildSessions: boolean) {
  if (kind === 'codex')
    return 'Codex persists subtask completion results, delivers them back to the owning conversation and wakes that conversation';
  if (reportsChildSessions)
    return 'OpenCode reports native subtask results to the owning conversation when the CLI advertises child session updates';
  return 'this runtime does not guarantee that native subtask results reach the conversation after the parent turn ends';
}
