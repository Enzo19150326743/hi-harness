import type { ConversationArtifact, Schedule } from '@hi-harness/contracts';
import type { WorkTab } from '../features/work/WorkScreen';

export type SettingsView =
  | 'root'
  | 'push'
  | 'general'
  | 'computer-use'
  | 'account'
  | 'about'
  | 'output-rules';

export type WorkspaceRoute =
  | { kind: 'main-chat' }
  | { kind: 'work'; tab?: WorkTab; goalId?: string; taskId?: string; progressId?: string }
  | { kind: 'notifications' }
  | { kind: 'schedules'; schedule?: Schedule }
  | { kind: 'settings'; subview: SettingsView }
  | { kind: 'add-connection' }
  | { kind: 'new-sidechat'; folderId?: string | undefined; chooseHarness: boolean }
  | { kind: 'activity' }
  | { kind: 'artifact'; conversationId: string; artifact: ConversationArtifact }
  | { kind: 'workbench' };

type NavigationAction =
  | { type: 'select'; route: WorkspaceRoute }
  | { type: 'push'; route: WorkspaceRoute }
  | { type: 'back' };

// Only pages enter history. A drawer selection replaces the primary destination.
export function navigate(stack: WorkspaceRoute[], action: NavigationAction): WorkspaceRoute[] {
  if (action.type === 'back') return stack.length > 1 ? stack.slice(0, -1) : stack;
  const route = action.route;
  if (action.type === 'select') return [route];
  const top = stack.at(-1);
  if (route.kind === 'settings' && top?.kind === 'settings' && route.subview === top.subview)
    return stack;
  // Returning through a linked goal must not create a goal → schedule → goal loop.
  if (
    route.kind === 'work' &&
    route.goalId &&
    top?.kind === 'schedules' &&
    top.schedule?.source.goalId === route.goalId &&
    stack.at(-2)?.kind === 'work'
  )
    return stack.slice(0, -1);
  return [...stack, route];
}

export function completeSwipe(distance: number, velocity: number, width: number) {
  'worklet';
  return distance > 0 && distance + velocity * 0.12 >= width * 0.4;
}

export const edgeWidth = 26;
