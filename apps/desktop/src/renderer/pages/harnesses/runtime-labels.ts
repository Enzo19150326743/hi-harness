import type { InstallableHarnessKind } from '@hi-harness/contracts';

export const runtimeDisplayOrder = [
  'codex',
  'claude-code',
  'antigravity',
  'pi',
  'openclaw',
  'opencode',
  'gemini',
  'qwen-code',
  'trae',
  'dsh',
] as const satisfies readonly InstallableHarnessKind[];

export const harnessLabels = {
  dsh: 'DeepSeek Harness',
  pi: 'Pi',
  codex: 'Codex',
  'claude-code': 'Claude Code',
  openclaw: 'OpenClaw',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
  'qwen-code': 'Qwen Code',
  trae: 'TRAE CLI',
};

export const runtimeIcons = {
  dsh: './source-deepseek.svg',
  pi: './source-pi.svg',
  codex: './source-codex.png',
  'claude-code': './source-claude.svg',
  openclaw: './source-openclaw.svg',
  opencode: './source-opencode.png',
  antigravity: './source-antigravity.svg',
  gemini: './source-gemini.svg',
  'qwen-code': './source-qwen.svg',
  trae: './source-trae.svg',
};

const runtimeSearchAliases: Partial<Record<InstallableHarnessKind, string[]>> = {
  codex: ['openai', 'chatgpt'],
  'claude-code': ['anthropic'],
  antigravity: ['google'],
  gemini: ['google'],
  dsh: ['deepseek'],
  trae: ['traecli'],
};

export function runtimeSearch(query: string) {
  const normalize = (text: string) => text.toLowerCase().replace(/[\s_-]/g, '');
  const term = normalize(query);
  function matches(kind: InstallableHarnessKind, fields: (string | undefined)[] = []) {
    return (
      normalize(kind).includes(term) ||
      normalize(harnessLabels[kind]).includes(term) ||
      runtimeSearchAliases[kind]?.some((alias) => alias.startsWith(term)) ||
      fields.some((text) => text && normalize(text).includes(term))
    );
  }
  return { term, matches };
}
