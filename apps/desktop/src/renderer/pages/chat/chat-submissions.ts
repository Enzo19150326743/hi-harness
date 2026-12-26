import type { ChatMessage } from '@hi-harness/contracts';
import type { SubmittedMessage } from './chat-timeline.js';

type Submissions = { messages: SubmittedMessage[]; pending: boolean };
type Listener = (settled: boolean) => void;
const empty: Submissions = { messages: [], pending: false };

// A side chat can be unmounted and reopened while its send request is in flight.
export class ChatSubmissions {
  private entries = new Map<string, Submissions>();
  private listeners = new Map<string, Set<Listener>>();

  get(id: string) {
    return this.entries.get(id) ?? empty;
  }

  subscribe(id: string, notify: Listener) {
    const listeners = this.listeners.get(id) ?? new Set<Listener>();
    this.listeners.set(id, listeners);
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      if (!listeners.size) this.listeners.delete(id);
    };
  }

  private set(id: string, state: Submissions) {
    const settled = this.get(id).pending && !state.pending;
    if (state.pending || state.messages.length) this.entries.set(id, state);
    else this.entries.delete(id);
    for (const notify of this.listeners.get(id) ?? []) notify(settled);
  }

  start(item: SubmittedMessage) {
    const { conversationId, clientMessageId } = item;
    const previous = this.get(conversationId).messages;
    this.set(conversationId, {
      pending: true,
      messages: [...previous.filter((entry) => entry.clientMessageId !== clientMessageId), item],
    });
  }

  finish(
    id: string,
    clientMessageId: string,
    result: { confirmed: ChatMessage | undefined } | { failure: SubmittedMessage['status'] },
  ) {
    const messages = this.get(id).messages.flatMap((item): SubmittedMessage[] => {
      if (item.clientMessageId !== clientMessageId) return [item];
      if ('failure' in result) return [{ ...item, pendingTurn: false, status: result.failure }];
      // Only an open view needs a confirmed placeholder until its next snapshot.
      if (!result.confirmed || !this.listeners.has(id)) return [];
      return [{ ...item, message: result.confirmed, status: undefined }];
    });
    this.set(id, { pending: false, messages });
  }

  reconcile(id: string, previous: SubmittedMessage[], remaining: SubmittedMessage[]) {
    const state = this.get(id);
    if (state.messages === previous && remaining !== previous)
      this.set(id, { ...state, messages: remaining });
  }
}
