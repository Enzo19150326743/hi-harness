/** Read-only attention projection. Opening or dismissing it never approves or retries work. */
export interface AttentionItem {
  key: string;
  /** Unified output delivery; absence denotes a legacy/business notification. */
  outputRequestId?: string;
  outputChannels?: string[];
  /** Changes only when a desktop offer is withdrawn for later delivery. Read state stays keyed by key. */
  outputOffer?: number;
  kind: 'approval' | 'result' | 'failed' | 'unknown';
  conversationId: string;
  /** Present for imported native side chats, which have their own read state. */
  conversationPurpose?: 'history';
  /** Present when the destination is a Goal conversation. */
  goalId?: string;
  runId?: string;
  approvalId?: string;
  sourceLabel: string;
  /** Product-owned card copy. Absent for legacy payloads and plugin-provided copy. */
  presentation?: {
    source: 'main' | 'side' | 'goal';
    conversationTitle?: string;
    variant: 'approval' | 'failed' | 'reply' | 'result' | 'goal-update' | 'message';
  };
  /** The visible reply to locate in the destination conversation. */
  messageId?: string;
  /** The owner viewed this result message in a connected client. */
  seen?: true;
  title: string;
  summary: string;
  createdAt: string;
  requiresAction: boolean;
  /** Eligibility only; the native host still applies focus, permission and mute rules. */
  systemNotification: boolean;
}
export interface AttentionWork {
  id: string;
  title: string;
  goalId?: string;
}
export interface AttentionSnapshot {
  cursor: string;
  runningCount: number;
  queuedCount: number;
  activeWork: AttentionWork[];
  items: AttentionItem[];
}
