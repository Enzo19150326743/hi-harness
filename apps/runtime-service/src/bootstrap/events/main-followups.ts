import type { Event, ReceivedEvent, RequestContext } from '@hi-harness/contracts';
import type { ConversationContextPort } from '@hi-harness/conversations';
import { tokenizeMemoryText } from '@hi-harness/memory';
import type { MemoryService } from '@hi-harness/memory/generation';
import { createPromptService } from '@hi-harness/prompts';

export type ReadFollowupSources = MemoryService['recentFollowupSources'];
type RelatedInput = {
  request_id: string;
  createdAt: string;
  text: string;
  messageId?: string;
  memoryId?: string;
  checkScope?: string;
};
const horizon = 14 * 24 * 60 * 60 * 1000;

// Only body values describe new information. Repeated JSON keys, client details and
// source-provided conversation history must not manufacture a match.
function bodyText(body: Event['body']): string {
  let text = '';
  function collect(value: Event['body']) {
    if (typeof value === 'string') text += value.slice(0, 4096 - text.length) + '\n';
    else if (value && typeof value === 'object') {
      for (const part of Object.values(value)) {
        if (text.length >= 4096) break;
        collect(part);
      }
    }
  }
  collect(body);
  return text.trim();
}

function features(text: string) {
  const terms = tokenizeMemoryText(text);
  const identifiers = new Set(
    [...text.normalize('NFKC').matchAll(/(?<!\w)[A-Z]{3,10}(?!\w)/g)].map((m) =>
      m[0].toLowerCase(),
    ),
  );
  for (const term of terms)
    if (term.length >= 4 && /[a-z]/.test(term) && /\d/.test(term)) identifiers.add(term);
  return {
    identifiers,
    words: terms.filter((t) => /^\p{L}{5,}$/u.test(t)),
    pairs: terms.filter((t) => /^\p{Script=Han}{2}$/u.test(t)),
  };
}

// Only single-separator IDs use an exact compound index key. The tokenizer
// returns whole chains such as "report:dx99-2:12", so also consider adjacent
// parts without materializing every possible subchain.
function addSubjectTerms(keys: Set<string>, normalized: string, terms: Set<string>) {
  for (const term of terms) if (term.length <= 48 && /^[a-z0-9]+$/.test(term)) keys.add(term);
  for (const match of normalized.matchAll(/(?<!\w)(?=(\w+[.:/-]\w+))/g)) {
    const code = match[1]!;
    if (code.length <= 48 && /[a-z]/.test(code) && /[0-9]/.test(code)) keys.add(code);
  }
}

function matchesSubject(scope: string, normalized: string, terms: Set<string>) {
  if (/^[a-z0-9]+$/.test(scope)) return terms.has(scope);
  if (!/^\w+(?:[.:/-]\w+)+$/.test(scope) || !/[a-z]/.test(scope) || !/[0-9]/.test(scope))
    return normalized.includes(scope);
  // A longer code can precede a valid occurrence in the same message.
  for (let at = normalized.indexOf(scope); at >= 0; at = normalized.indexOf(scope, at + 1)) {
    if (!/\w/.test(normalized.charAt(at - 1)) && !/\w/.test(normalized.charAt(at + scope.length)))
      return true;
  }
  return false;
}

type FollowupEvent = {
  event: Event;
  terms: Set<string>;
  normalized: string;
  before: number;
};
type RankedInput = { score: number; input: RelatedInput };

// Keep normalized text and token sets for one lookup only. Do not split
// individual events or let a later group reset the batch-wide evidence budget.
function* followupWindows(received: readonly ReceivedEvent[], conversationId: string) {
  let group: FollowupEvent[] = [];
  let size = 0;
  for (const { event } of received) {
    if (
      event.client.app === 'hh.scheduler' ||
      event.request_id.length > 160 ||
      (event.target && (event.target.type !== 'main_session' || event.target.id !== conversationId))
    )
      continue;
    const body = bodyText(event.decision_preview?.body ?? event.body);
    const normalized = body.normalize('NFKC').toLowerCase();
    if (group.length && (group.length >= 64 || size + normalized.length > 32768)) {
      yield group;
      group = [];
      size = 0;
    }
    const terms = new Set(tokenizeMemoryText(body));
    group.push({
      event,
      terms,
      normalized,
      before: Date.parse(event.timestamp),
    });
    size += normalized.length;
  }
  if (group.length) yield group;
}

/** A shortlist, never a decision to notify. One exact code, two words or three Han bigrams. */
export async function relatedMainInputs(
  read: ReadFollowupSources,
  context: RequestContext,
  conversationId: string,
  received: readonly ReceivedEvent[],
): Promise<RelatedInput[]> {
  const since = Date.now() - horizon;
  const best = new Map<string, RankedInput>();
  for (const material of followupWindows(received, conversationId)) {
    const lookupTerms = new Set<string>();
    for (const { normalized, terms } of material) addSubjectTerms(lookupTerms, normalized, terms);
    const sources = await read(context, conversationId, {
      terms: [...lookupTerms],
      body: material.map(({ normalized }) => normalized).join('\0'),
    });
    rankFollowups(material, sources, since, best);
  }
  return [...best.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(({ input }) => input);
}

function rankFollowups(
  material: readonly FollowupEvent[],
  sources: Awaited<ReturnType<ReadFollowupSources>>,
  since: number,
  best: Map<string, RankedInput>,
) {
  const inputs = sources
    .filter(
      ({ createdAt, text }) => Date.parse(createdAt) >= since && Array.from(text).length <= 160,
    )
    .map(({ sourceId, memoryId, checkScope, createdAt, text }) => ({
      checkScope,
      scope: checkScope?.normalize('NFKC').toLowerCase(),
      sourceId,
      memoryId,
      createdAt,
      text,
      ...features(checkScope ? checkScope + ' ' + text : text),
    }));
  if (!inputs.length) return;

  for (const { event, terms, before, normalized } of material) {
    const matches = [];
    const scopedTexts = new Set<string>();
    for (const input of inputs) {
      const { scope, identifiers, words, pairs } = input;
      if (Date.parse(input.createdAt) >= before) continue;
      if (scope && !matchesSubject(scope, normalized, terms)) continue;
      const matchedCode = [...identifiers].some((id) => terms.has(id));
      if (!matchedCode && [...identifiers].some((id) => /\d/.test(id))) continue;
      const score =
        (matchedCode ? 6 : 0) +
        3 * words.filter((term) => terms.has(term)).length +
        2 * pairs.filter((term) => terms.has(term)).length;
      if (score < 6) continue;
      if (scope) scopedTexts.add(input.text);
      matches.push({ input, score });
    }
    // Prefer a project check for this event. The same message may still match another event.
    for (const { input, score } of matches) {
      const { sourceId, memoryId, checkScope, scope, text, createdAt } = input;
      if (!scope && scopedTexts.has(text)) continue;
      // An identical criterion can apply to two different subjects in the same update.
      const key = JSON.stringify([scope, text]);
      if (score <= (best.get(key)?.score ?? 0)) continue;
      best.set(key, {
        score,
        input: {
          request_id: event.request_id,
          createdAt,
          text,
          ...(sourceId.startsWith('message:')
            ? { messageId: sourceId.slice('message:'.length) }
            : {}),
          ...(checkScope ? { checkScope } : memoryId ? { memoryId } : {}),
        },
      });
    }
  }
}

/** Recheck the delivered originals and current evidence instead of persisting a second copy. */
export async function mainEventFollowup(
  read: ReadFollowupSources,
  context: RequestContext,
  input: Parameters<ConversationContextPort['compile']>[1],
) {
  if (!input.eventBatch || input.background || (input.conversation.purpose ?? 'main') !== 'main')
    return;
  const actions = input.eventBatch.events.filter(
    ({ decision_result }) => decision_result.tag === 'do',
  );
  const related = await relatedMainInputs(
    read,
    context,
    input.conversation.conversationId,
    actions,
  );
  if (!related.length) return;
  const prompts = createPromptService();
  const checks = related.some((item) => item.checkScope)
    ? await prompts.render({ id: 'conversation.event-checks', version: '1.0.0', variables: {} })
    : undefined;
  const reminder = await prompts.render({
    id: 'conversation.event-followups',
    version: '1.1.0',
    variables: {
      checks: checks?.text.trim() ?? '',
      evidence: JSON.stringify(related).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e'),
    },
  });
  const query = actions
    .filter(({ event }) => related.some((match) => match.request_id === event.request_id))
    .map(({ event }) => bodyText(event.body))
    .join('\n');
  return { query, reminder: '<system-reminder>\n' + reminder.text.trim() + '\n</system-reminder>' };
}
