import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  fileHistoryDriver,
  visibleText,
  type HistoryReferenceContent,
} from '@hi-harness/harness-adapter/driver';
import type { GeminiOptions } from './contract.js';

export function historyDriver({ env = process.env }: GeminiOptions) {
  const home =
    env.GEMINI_CLI_HOME || (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();
  return fileHistoryDriver('gemini', {
    root: join(home, '.gemini', 'tmp'),
    subdirectory: 'chats',
    filename: /^session-[\w.-]+\.jsonl?$/,
    // Later patches and rewinds can remove the first user message used as the title.
    summaryRequiresFullLog: true,
    parse({ group }, [header, ...records]) {
      if (!header || typeof header.sessionId !== 'string' || header.kind === 'subagent') return;
      const messages = new Map<string, HistoryReferenceContent['messages'][number]>();
      // Older files store a complete array. JSONL updates replace a message by ID.
      for (const row of Array.isArray(header.messages) ? header.messages : records) {
        if (typeof row?.$rewindTo === 'string') {
          let discard = false;
          for (const id of messages.keys()) {
            if (id === row.$rewindTo) discard = true;
            if (discard) messages.delete(id);
          }
        }
        if (Array.isArray(row?.$patch?.removeIds)) {
          for (const id of row.$patch.removeIds) {
            if (typeof id === 'string') messages.delete(id);
          }
          continue;
        }
        if (row?.type !== 'user' && row?.type !== 'gemini') continue;
        const id = typeof row.id === 'string' ? row.id : String(messages.size);
        const text = visibleText(row.displayContent ?? row.content);
        if (text.trim())
          messages.set(id, { id, role: row.type === 'user' ? 'user' : 'assistant', text });
      }
      const cwd =
        Array.isArray(header.directories) && typeof header.directories[0] === 'string'
          ? header.directories[0]
          : group;
      return { id: header.sessionId, cwd, messages: [...messages.values()] };
    },
  });
}
