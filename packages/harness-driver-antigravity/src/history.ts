import { join } from 'node:path';
import {
  fileHistoryDriver,
  type HistoryReferenceContent,
} from '@hi-harness/harness-adapter/driver';
import type { AntigravityOptions } from './contract.js';
import { cliPaths } from './adapters/antigravity-settings.js';

export function historyDriver(options: AntigravityOptions) {
  const { app, alternateApp } = cliPaths(
    { args: options.commandArgs ?? [], env: options.env ?? process.env },
    false,
  );
  return fileHistoryDriver('antigravity', {
    root: join(app, 'brain'),
    ...(alternateApp && { fallbackRoot: join(alternateApp, 'brain') }),
    subdirectory: join('.system_generated', 'logs'),
    filename: /^transcript_full\.jsonl$/,
    parse({ group }, records) {
      const messages: HistoryReferenceContent['messages'] = [];
      for (const row of records) {
        if (row.status !== 'DONE' || typeof row.content !== 'string') continue;
        const user = row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT';
        if (!user && !(row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL')) continue;
        // The CLI appends editor state and system context after the request envelope.
        const text =
          user && row.content.startsWith('<USER_REQUEST>')
            ? /^<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(row.content)?.[1]?.trim()
            : row.content;
        if (text?.trim())
          messages.push({ id: String(row.step_index), role: user ? 'user' : 'assistant', text });
      }
      return { id: group, messages };
    },
  });
}
