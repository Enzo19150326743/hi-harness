import { dataScopeKey, type RequestContext } from '@hi-harness/contracts';

const maxConversations = 500;
const maxTagsPerConversation = 120;
const shortTagPattern = /^M([1-9]\d*)$/i;

interface ConversationBucket {
  nextIndex: number;
  lastQuery?: string;
  pathToTag: Map<string, string>;
  tagToPath: Map<string, string>;
}

export interface ResolvedMemoryTag {
  tag: string;
  path: string;
  query?: string;
}

export interface RecalledMemoryTags {
  setTurnQuery(context: RequestContext, conversationId: string, query: string): void;
  register(context: RequestContext, conversationId: string, path: string, query?: string): string;
  resolve(
    context: RequestContext,
    conversationId: string,
    tag: string,
  ): ResolvedMemoryTag | undefined;
}

export function normalizeMemoryTag(raw: string): string | undefined {
  const trimmed = raw.trim();
  const match = shortTagPattern.exec(trimmed);
  return match ? `M${match[1]}` : undefined;
}

export function createRecalledMemoryTags(): RecalledMemoryTags {
  // Never persist raw conversation text; keep only per-conversation short-tag -> readPath aliases.
  const conversations = new Map<string, ConversationBucket>();
  const key = (context: RequestContext, conversationId: string) =>
    JSON.stringify([dataScopeKey(context.scope), context.principalId, conversationId]);

  const touch = (bucketKey: string, create: boolean): ConversationBucket | undefined => {
    const existing = conversations.get(bucketKey);
    if (existing) {
      conversations.delete(bucketKey);
      conversations.set(bucketKey, existing);
      return existing;
    }
    if (!create) return undefined;
    const created: ConversationBucket = {
      nextIndex: 1,
      pathToTag: new Map(),
      tagToPath: new Map(),
    };
    conversations.set(bucketKey, created);
    if (conversations.size > maxConversations) {
      conversations.delete(conversations.keys().next().value!);
    }
    return created;
  };

  return {
    setTurnQuery(context, conversationId, query) {
      const trimmed = query.trim();
      if (!trimmed) return;
      const bucket = touch(key(context, conversationId), true)!;
      bucket.lastQuery = Array.from(trimmed).slice(0, 1024).join('');
    },
    register(context, conversationId, path, query) {
      const bucket = touch(key(context, conversationId), true)!;
      if (query?.trim()) {
        bucket.lastQuery = Array.from(query.trim()).slice(0, 1024).join('');
      }
      const existing = bucket.pathToTag.get(path);
      if (existing) {
        bucket.tagToPath.delete(existing);
        bucket.tagToPath.set(existing, path);
        return existing;
      }
      const tag = `M${bucket.nextIndex++}`;
      bucket.pathToTag.set(path, tag);
      bucket.tagToPath.set(tag, path);
      if (bucket.tagToPath.size > maxTagsPerConversation) {
        const oldestTag = bucket.tagToPath.keys().next().value!;
        const oldestPath = bucket.tagToPath.get(oldestTag);
        bucket.tagToPath.delete(oldestTag);
        if (oldestPath) bucket.pathToTag.delete(oldestPath);
      }
      return tag;
    },
    resolve(context, conversationId, rawTag) {
      const tag = normalizeMemoryTag(rawTag);
      if (!tag) return undefined;
      const bucket = touch(key(context, conversationId), false);
      if (!bucket) return undefined;
      const path = bucket.tagToPath.get(tag);
      if (!path) return undefined;
      return {
        tag,
        path,
        ...(bucket.lastQuery ? { query: bucket.lastQuery } : {}),
      };
    },
  };
}
