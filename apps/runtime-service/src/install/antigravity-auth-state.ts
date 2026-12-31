import { removeMatchingLocalFile } from '@hi-harness/fs';
import { join } from 'node:path';

export function clearStaleAntigravityKey(home: string) {
  const path = join(home, '.gemini', 'antigravity-cli', 'cache', 'acp-auth-state.json');
  return removeMatchingLocalFile(home, path, 4096, (text) => {
    try {
      return JSON.parse(text.replace(/^\uFEFF/, ''))?.methodId === 'gemini-api-key';
    } catch {
      return false;
    }
  });
}
