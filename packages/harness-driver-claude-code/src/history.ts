import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  fileHistoryDriver,
  visibleText,
  type HistoryReferenceContent,
} from '@hi-harness/harness-adapter/driver';
import type { ClaudeCodeOptions } from './contract.js';

export function historyDriver({ env = process.env, cwd }: ClaudeCodeOptions) {
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();
  return fileHistoryDriver('claude-code', {
    root: resolve(cwd, env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects'),
    filename: /^(?!agent-)[\w-]+\.jsonl$/,
    parse({ name }, records) {
      const id = name.slice(0, -6);
      const messages: HistoryReferenceContent['messages'] = [];
      let title: string | undefined;
      let project: string | undefined;
      for (const row of records) {
        if (row.isSidechain || row.isMeta || (row.sessionId && row.sessionId !== id)) continue;
        if (row.type === 'custom-title' && typeof row.customTitle === 'string')
          title = row.customTitle;
        if (row.type !== 'user' && row.type !== 'assistant') continue;
        const message = row.message;
        if (!message || typeof message !== 'object' || !('content' in message)) continue;
        if ('role' in message && message.role !== row.type) continue;
        const text = visibleText(message.content);
        if (!text.trim() || row.isCompactSummary || row.isApiErrorMessage) continue;
        if (typeof row.cwd === 'string') project ??= row.cwd;
        messages.push({
          role: row.type,
          text,
          id: typeof row.uuid === 'string' ? row.uuid : String(messages.length),
        });
      }
      return { id, messages, ...(title && { title }), ...(project && { cwd: project }) };
    },
  });
}
