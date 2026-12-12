import type { Snapshot } from './api.js';

/** Native metadata. Product ownership and authorization are decided by the consumer. */
export interface HistoryMetadata {
  originator?: string | null | undefined;
  threadSource?: string | null | undefined;
  source?: unknown;
  projectId?: string | null | undefined;
}
export interface HistoryReference {
  id: string;
  title: string;
  cwd?: string;
  projectId?: string;
  updatedAt?: string;
  metadata?: HistoryMetadata;
}
export interface HistoryReferenceContent extends HistoryReference {
  content: string;
  messages: {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    createdAt?: string;
    nativeRunId?: string;
  }[];
}
export interface WorkspaceProject {
  id: string;
  name: string;
  roots: { path: string }[];
  position: number;
  metadata: Record<string, string>;
}
export interface WorkspaceThread extends HistoryMetadata {
  id: string;
  name?: string | null | undefined;
  model?: string | null | undefined;
  modelProvider?: string | undefined;
  preview?: string | undefined;
  cwd: string;
  /** Older native archive entries can lack a modification time. Unix seconds when present. */
  updatedAt?: number | undefined;
  status: { type: string };
}
export interface WorkspaceDesktopProjects {
  projects: { id: string; name: string; rootPaths: string[] }[];
  assignment(threadId: string, cwd?: string): string | null | undefined;
}
export interface WorkspaceThreadInput {
  projectId: string | null;
  cwd?: string;
  runtimeWorkspaceRoots?: string[];
  /** Select mounted declarations to prepare on this connection; does not start a Run. */
  toolNames?: readonly string[];
}
/** Typed workspace operations on one authorized, Host-owned connection. No lifecycle ownership. */
export interface Workspace {
  projects(
    cursor?: string,
    limit?: number,
  ): Promise<{ items: WorkspaceProject[]; nextCursor?: string | undefined }>;
  project(id: string): Promise<WorkspaceProject>;
  createProject(input: {
    name: string;
    roots: { path: string }[];
    idempotencyKey: string;
    metadata: Record<string, string>;
    /** Metadata field reserved by the caller for identifying this mutation after an ambiguous reply. */
    receiptMetadataKey?: string;
    threads?: string[];
  }): Promise<WorkspaceProject>;
  updateProject(input: {
    projectId: string;
    name: string;
    roots: { path: string }[];
  }): Promise<WorkspaceProject>;
  moveProject(projectId: string, beforeProjectId: string | null): Promise<true>;
  deleteProject(projectId: string): Promise<true>;
  threads(input: {
    cursor?: string | undefined;
    limit?: number | undefined;
    projectId?: string | null | undefined;
    archived?: boolean | undefined;
    query?: string | undefined;
  }): Promise<{ items: WorkspaceThread[]; nextCursor?: string | undefined }>;
  thread(id: string): Promise<WorkspaceThread>;
  containsThread(id: string, archived: boolean, cwd?: string): Promise<boolean>;
  createThread(input: WorkspaceThreadInput): Promise<WorkspaceThread>;
  renameThread(threadId: string, name: string): Promise<true>;
  assignThread(threadId: string, projectId: string | null): Promise<true>;
  archiveThread(threadId: string): Promise<true>;
  unarchiveThread(threadId: string): Promise<true>;
  deleteThread(threadId: string): Promise<true>;
  desktopProjects(): Promise<WorkspaceDesktopProjects | undefined>;
}
/** Native protocol; preparation keeps the thread in this connection's writer. */
export interface WorkspacePort extends Omit<Workspace, 'createThread'> {
  prepareThread(
    input: Omit<WorkspaceThreadInput, 'toolNames'>,
    tools: Snapshot['tools'],
  ): Promise<WorkspaceThread>;
}
export class WorkspaceError extends Error {
  constructor(
    readonly code: 'unsupported' | 'unavailable' | 'rejected' | 'unknown' | 'busy',
    message = 'workspace_' + code,
  ) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

export const referenceTurnSeparator = '\n\n';

/** Format a single conversation turn for a read-only history reference. */
export function formatReferenceTurn(message: { role: 'user' | 'assistant'; text: string }): string {
  return (message.role === 'user' ? '用户：\n' : '助手：\n') + message.text;
}

/** Join formatted conversation turns into a single reference transcript. */
export function formatReferenceContent(
  messages: readonly { role: 'user' | 'assistant'; text: string }[],
): string {
  return messages.map(formatReferenceTurn).join(referenceTurnSeparator);
}
