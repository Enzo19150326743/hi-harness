import type { WikiRecallReference } from '@hi-harness/contracts';
import { createPromptService } from '@hi-harness/prompts';
import type { StorageTransaction } from '@hi-harness/storage';
import type { RuntimeConversationOptions } from './chat-api.js';

export interface RecallUpdate {
  notice: string;
  retire: readonly string[];
}

// A tag follows a document through edits. Keep each version distinct so that
// acknowledging a correction cannot discard a newer excerpt with the same tag.
const key = (ref: WikiRecallReference) => ref.tag + ':' + ref.revision;
const limit = 32;

/** Only inputs admitted to this native session. Never store the excerpt itself. */
export class SessionRecalls {
  private readonly seen = new Map<string, WikiRecallReference>();

  get size() {
    return this.seen.size;
  }

  record(refs?: readonly WikiRecallReference[]) {
    for (const ref of refs ?? []) {
      this.seen.delete(key(ref));
      this.seen.set(key(ref), ref);
      if (this.seen.size > limit) this.seen.delete(this.seen.keys().next().value!);
    }
  }

  clear() {
    this.seen.clear();
  }

  acknowledge(retired?: readonly string[]) {
    for (const id of retired ?? []) this.seen.delete(id);
  }

  async check(
    tx: StorageTransaction,
    stale: RuntimeConversationOptions['staleWikiRecalls'],
    pending?: readonly string[],
  ): Promise<RecallUpdate | undefined> {
    if (!stale) return;
    const refs = [...this.seen.values()].filter((ref) => !pending?.includes(key(ref)));
    if (!refs.length) return;
    // Unavailable evidence is not a confirmed removal. Keep the references
    // for a later check and leave unrelated conversation work available.
    const changed = await stale(tx, refs).catch(() => undefined);
    const uncertain = changed ?? refs;
    if (!uncertain.length) return;
    const reminder = await createPromptService().render({
      id: 'conversation.recall-update',
      version: '1.0.0',
      variables: { tags: [...new Set(uncertain.map(({ tag }) => tag))].join(', ') },
    });
    return {
      notice: '<system-reminder>\n' + reminder.text.trim() + '\n</system-reminder>\n\n',
      retire: changed?.map(key) ?? [],
    };
  }
}
