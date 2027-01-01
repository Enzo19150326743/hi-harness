import type { Event, ReceivedEvent, RequestContext } from '@hi-harness/contracts';
import { eventIdFromRequestId } from '@hi-harness/contracts/event-id';
import type { ConversationContextPort } from '@hi-harness/conversations';
import { tokenizeMemoryText } from '@hi-harness/memory';
import {
  eventCheckVersion,
  matchesCheckGroup,
  type MemoryService,
} from '@hi-harness/memory/generation';
import { createPromptService } from '@hi-harness/prompts';
import { bodyText, eventGroup, matchesSubject, inactiveCheck } from './followup-group.js';

export type ReadFollowupSources = MemoryService['recentFollowupSources'];
type RelatedInput = {
  request_id: string;
  createdAt: string;
  text: string;
  messageId?: string;
  memoryId?: string;
  checkScope?: string;
  /** Confirms locator equality only. It does not verify the sender or approve an action. */
  matchedUserSource?: string;
};
// Only input is visible to the model. A cited project check additionally
// retains its document and binding on the host until we freeze the run.
type RankedInput = {
  score: number;
  input: RelatedInput;
  check?: { memoryId: string; group: string | undefined; revision: number | undefined };
};
const horizon = 14 * 24 * 60 * 60 * 1000;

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

type FollowupEvent = {
  event: Event;
  source: string | null;
  terms: Set<string>;
  normalized: string;
  before: number;
};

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
      source: eventGroup(event),
      terms,
      normalized,
      before: Date.parse(event.timestamp),
    });
    size += normalized.length;
  }
  if (group.length) yield group;
}

/** A shortlist, never a decision to notify. One exact code, two words or three Han bigrams. */
async function selectMainInputs(
  read: ReadFollowupSources,
  context: RequestContext,
  conversationId: string,
  received: readonly ReceivedEvent[],
  inactive?: Parameters<ConversationContextPort['compile']>[1]['inactiveEventGoals'],
): Promise<RankedInput[]> {
  const since = Date.now() - horizon;
  const best = new Map<string, RankedInput>();
  let stopped: Parameters<typeof inactiveCheck>[0] | undefined;
  for (const material of followupWindows(received, conversationId)) {
    const lookupTerms = new Set<string>();
    const roomTerms = new Map<string, Set<string>>();
    for (const { normalized, terms, source } of material) {
      addSubjectTerms(lookupTerms, normalized, terms);
      if (!source) continue;
      const keys = roomTerms.get(source) ?? new Set<string>();
      if (!source.includes(':')) {
        for (const [term] of normalized.matchAll(/[a-z0-9]+/g)) keys.add(term);
      }
      roomTerms.set(source, keys);
    }
    const sources = await read(context, conversationId, {
      roomTerms,
      matchesSource: (key, subject) =>
        key.includes(':') ||
        material.some(
          ({ source, normalized, terms }) =>
            matchesCheckGroup(key, source) &&
            matchesSubject(subject, normalized, terms, key !== 'all_groups'),
        ),
      terms: [...lookupTerms],
      body: material.map(({ normalized }) => normalized).join('\0'),
    });
    if (sources.some((s) => s.sourceMains)) stopped ??= (await inactive?.()) ?? [];
    const eligible = sources.filter(
      (s) =>
        !s.sourceMains ||
        !s.checkScope ||
        !inactiveCheck(stopped ?? [], context, conversationId, s.sourceMains, s.checkScope),
    );
    rankFollowups(material, eligible, since, best);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 2);
}

function rankFollowups(
  material: readonly FollowupEvent[],
  sources: Awaited<ReturnType<ReadFollowupSources>>,
  since: number,
  best: Map<string, RankedInput>,
) {
  const inputs = sources
    .filter(({ createdAt, text, sourceMains }) =>
      sourceMains
        ? Array.from(text).length <= 512
        : Date.parse(createdAt) >= since && Array.from(text).length <= 160,
    )
    .map((source) => ({
      ...source,
      scope: source.checkScope?.normalize('NFKC').toLowerCase(),
      ...features(source.checkScope ? source.checkScope + ' ' + source.text : source.text),
    }));
  if (!inputs.length) return;

  for (const { event, source, terms, before, normalized } of material) {
    const matches = [];
    const scopedTexts = new Set<string>();
    const specificity = new Map<string, number>();
    for (const input of inputs) {
      if (!matchesCheckGroup(input.followupGroup, source)) continue;
      const { scope, identifiers, words, pairs } = input;
      if (Date.parse(input.createdAt) >= before) continue;
      // A resource identifies its own subject, a room alone does not.
      const resource = input.sourceMains && input.followupGroup?.includes(':');
      if (!resource && scope && !matchesSubject(scope, normalized, terms, !!input.sourceMains))
        continue;
      const matchedCode = [...identifiers].some((id) => matchesSubject(id, normalized, terms));
      if (!input.sourceMains && !matchedCode && [...identifiers].some((id) => /\d/.test(id)))
        continue;
      const score =
        (matchedCode || input.sourceMains ? 6 : 0) +
        3 * words.filter((term) => terms.has(term)).length +
        2 * pairs.filter((term) => terms.has(term)).length;
      if (score < 6) continue;
      if (scope) scopedTexts.add(input.text);
      // Resolve equivalent checks for this event before ranking the batch.
      const criterion = JSON.stringify([scope, input.text]);
      const priority = !input.followupGroup ? 0 : input.followupGroup === 'all_groups' ? 1 : 2;
      if (priority <= (specificity.get(criterion) ?? -1)) continue;
      specificity.set(criterion, priority);
      matches.push({ input, score, criterion, priority });
    }
    // Prefer a project check for this event. The same message may still match another event.
    for (const { input, score, criterion, priority } of matches) {
      if (priority !== specificity.get(criterion)) continue;
      const { sourceId, memoryId, checkScope, scope, text, createdAt } = input;
      if (!scope && scopedTexts.has(text)) continue;
      // An identical criterion can apply to two different subjects in the same update.
      const key = JSON.stringify([scope, text, input.followupGroup]);
      if (score <= (best.get(key)?.score ?? 0)) continue;
      best.set(key, {
        score,
        ...(checkScope &&
          memoryId && {
            check: { memoryId, group: input.followupGroup, revision: input.checkBindingRevision },
          }),
        input: {
          request_id: event.request_id,
          createdAt,
          text,
          ...(sourceId.startsWith('message:')
            ? { messageId: sourceId.slice('message:'.length) }
            : {}),
          ...(input.sourceMains &&
            input.followupGroup && {
              matchedUserSource: input.followupGroup.includes(':')
                ? input.followupGroup.split(':', 1)[0]!
                : 'group',
            }),
          ...(checkScope ? { checkScope } : memoryId ? { memoryId } : {}),
        },
      });
    }
  }
}

export async function relatedMainInputs(...args: Parameters<typeof selectMainInputs>) {
  return (await selectMainInputs(...args)).map(({ input }) => input);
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
  const selected = await selectMainInputs(
    read,
    context,
    input.conversation.conversationId,
    actions,
    input.inactiveEventGoals,
  );
  if (!selected.length) return;
  const related = selected.map(({ input }) => input);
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
  const deliveryId = input.eventBatch.batch_id;
  const eventChecks = selected.flatMap(({ input: lead, check }) =>
    check && lead.messageId
      ? [
          {
            deliveryId,
            messageId: lead.messageId,
            memoryId: check.memoryId,
            eventId: eventIdFromRequestId(lead.request_id),
            version: eventCheckVersion(lead.checkScope, lead.text, check.group, check.revision),
          },
        ]
      : [],
  );
  const query = actions
    .filter(({ event }) => related.some((match) => match.request_id === event.request_id))
    .map(({ event }) => bodyText(event.body))
    .join('\n');
  return {
    query,
    eventChecks,
    reminder: '<system-reminder>\n' + reminder.text.trim() + '\n</system-reminder>',
  };
}
