import type { InstallableHarnessKind } from '@hi-harness/contracts';
import { en, zhCN } from '../../i18n/locale-messages.js';

export const runtimeDisplayOrder = [
  'codex',
  'claude-code',
  'antigravity',
  'pi',
  'openclaw',
  'opencode',
  'gemini',
  'workbuddy',
  'qwen-code',
  'trae',
  'dsh',
  'kimi',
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
  workbuddy: 'WorkBuddy',
  'qwen-code': 'Qwen Code',
  trae: 'TRAE CLI',
  kimi: 'Kimi Code CLI',
};

export const runtimeIcons: Record<keyof typeof harnessLabels, string> = {
  dsh: './source-deepseek.svg',
  pi: './source-pi.svg',
  codex: './source-codex.png',
  'claude-code': './source-claude.svg',
  openclaw: './source-openclaw.svg',
  opencode: './source-opencode.png',
  antigravity: './source-antigravity.svg',
  gemini: './source-gemini.svg',
  workbuddy: './source-workbuddy.svg',
  'qwen-code': './source-qwen.svg',
  trae: './source-trae.svg',
  kimi: './source-kimi.svg',
};

const runtimeSearchAliases: Partial<Record<InstallableHarnessKind, string[]>> = {
  codex: ['openai', 'chatgpt'],
  'claude-code': ['anthropic'],
  antigravity: ['google'],
  gemini: ['google'],
  workbuddy: [
    'codebuddy',
    en['settings.runtime.workBuddyVendor'].toLowerCase(),
    zhCN['settings.runtime.workBuddyVendor'],
  ],
  dsh: ['deepseek'],
  trae: ['traecli'],
  kimi: ['moonshot'],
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

export function runtimeIcon(kind: string): string | undefined {
  return Object.hasOwn(runtimeIcons, kind)
    ? runtimeIcons[kind as keyof typeof runtimeIcons]
    : undefined;
}
