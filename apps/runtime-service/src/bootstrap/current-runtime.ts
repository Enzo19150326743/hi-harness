const runtimeLabels: Readonly<Record<string, string>> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  opencode: 'OpenCode',
  openclaw: 'OpenClaw',
  pi: 'Pi',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
  dsh: 'DeepSeek Harness',
  trae: 'TRAE CLI',
  workbuddy: 'WorkBuddy',
  kimi: 'Kimi Code CLI',
};

/**
 * Objective display name of the current session runtime for system prompt context.
 * Reports only which runtime is active, without runtime-specific subagent or wake-up claims.
 */
export function currentRuntimeName(kind: string | undefined): string {
  const normalized = kind?.trim();
  if (!normalized) return 'unknown';
  return runtimeLabels[normalized] ?? normalized;
}
