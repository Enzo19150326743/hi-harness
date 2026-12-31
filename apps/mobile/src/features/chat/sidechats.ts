import type {
  ChatProfile,
  ChatSnapshot,
  RuntimeModelSelection,
  SidechatSummary,
  SidechatWorkspace,
} from '@hi-harness/contracts';
import type { ChatClientInstance } from '../../session/chat-coordinator';

export type Project = { id: string; name: string; virtual?: boolean };

export function projectsFor(workspace: SidechatWorkspace | null) {
  const projects: Project[] = [...(workspace?.folders ?? [])];
  const names = new Set(projects.map((p) => p.name));
  for (const item of workspace?.sessions ?? []) {
    const name = item.repo?.trim();
    if (name && !item.folderId && !names.has(name)) {
      names.add(name);
      projects.push({ id: 'repo:' + name, name, virtual: true });
    }
  }
  return projects;
}

export function projectFor(item: SidechatSummary, projects: Project[]) {
  return (
    projects.find((p) => p.id === item.folderId) ??
    (!item.folderId ? projects.find((p) => p.name === item.repo?.trim()) : undefined)
  );
}

export function sidechatGroup(item: SidechatSummary) {
  if (item.archived) return 'archived';
  if (item.external) return 'external';
  if (item.status === 'running') return 'working';
  if (item.autoSettled && item.status !== 'attention') return 'settled';
  return 'active';
}

const labels: Record<string, string> = {
  codex: 'Codex',
  opencode: 'OpenCode',
  openclaw: 'OpenClaw',
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  pi: 'Pi',
  gemini: 'Gemini CLI',
  'qwen-code': 'Qwen Code',
  trae: 'TRAE CLI',
  dsh: 'DeepSeek Harness',
  workbuddy: 'WorkBuddy',
  kimi: 'Kimi Code CLI',
};
export function harnessName(kind: string) {
  return Object.hasOwn(labels, kind) ? labels[kind]! : kind;
}

export function sidechatKind(item: SidechatSummary, workspace: SidechatWorkspace | null) {
  return (
    item.runtimeKind ??
    workspace?.sources?.find((s) => s.profileId === item.profileId)?.kind ??
    item.profileId ??
    ''
  );
}
export function sidechatSource(item: SidechatSummary, workspace: SidechatWorkspace | null) {
  return item.sourceLabel || harnessName(sidechatKind(item, workspace));
}

export function sidechatProfiles(
  profiles: readonly ChatProfile[],
  sources: SidechatWorkspace['sources'] | undefined,
) {
  return profiles.filter((p) => !sources || sources.some((s) => s.profileId === p.profileId));
}

export function canStart(profile: ChatProfile) {
  if (profile.availability !== 'ready') return false;
  const capabilities = profile.capabilities;
  return (
    profile.kind !== 'openclaw' ||
    !!(
      capabilities?.actions?.createConversation?.available &&
      capabilities.actions.continueConversation?.available &&
      capabilities.supportsTurnStart
    )
  );
}

// The bounded event window repeats the last tool result on every streamed snapshot.
export function lastSidechatUpdate(events: ChatSnapshot['events']) {
  for (let i = events.length - 1; i >= 0; i--) {
    const { runId, event } = events[i]!;
    if (
      event.type === 'tool_completed' &&
      !event.failed &&
      /(?:^|__)sidechat_(?:dispatch|list)$/.test(event.name)
    ) {
      return runId + '/' + event.callId;
    }
  }
}

export function sidechatMatcher(sessions: SidechatSummary[]) {
  const counts = new Map<string, number>();
  for (const item of sessions) {
    const name = item.title.trim();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return (text: string) =>
    sessions
      .filter((item) => {
        const name = item.title.trim();
        return (
          text.includes(item.conversationId) ||
          (name.length >= 2 && counts.get(name) === 1 && text.includes(name))
        );
      })
      .slice(0, 4);
}

export interface FirstTurn {
  profileId: string;
  model?: RuntimeModelSelection | undefined;
  project?: Project | undefined;
  text: string;
  clientConversationId: string;
  clientMessageId: string;
}

// Retrying an unconfirmed first turn must reuse both IDs, even if the send reached the host.
export async function sendFirstTurn(
  client: Pick<
    ChatClientInstance,
    'createHistoryDraft' | 'selectRuntime' | 'manageSidechats' | 'send'
  >,
  input: FirstTurn,
  isCurrent: () => boolean,
) {
  const { profileId, model, project, text, clientConversationId, clientMessageId } = input;
  const draft = await client.createHistoryDraft(profileId, clientConversationId);
  if (!isCurrent()) return;
  if (draft.purpose !== 'history' || draft.profileId !== profileId)
    throw new Error('Unexpected side chat');
  const { conversationId } = draft;
  const single = Array.from(text.trim().replace(/\s+/g, ' '));
  const title = single.length > 36 ? single.slice(0, 36).join('') + '…' : single.join('');
  // If the first send already reached the service, its run can lock model and metadata changes.
  if (!draft.messages?.length) {
    if (model) {
      await client.selectRuntime(conversationId, { profileId, model });
      if (!isCurrent()) return;
    }
    await client.manageSidechats({ action: 'rename', conversationId, name: title });
    if (!isCurrent()) return;
    if (project && !project.virtual) {
      await client.manageSidechats({ action: 'move', conversationId, folderId: project.id });
      if (!isCurrent()) return;
    }
  }
  await client.send(conversationId, text, clientMessageId, { response: 'receipt' });
  if (isCurrent()) return { conversationId, title };
}
