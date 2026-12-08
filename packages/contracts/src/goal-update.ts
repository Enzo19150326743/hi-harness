export interface ChatEvidenceSource {
  messageId: string;
  conversationId: string;
  seq: number;
  preview: string;
  createdAt: string;
  title: string;
  purpose: 'main' | 'goal' | 'history';
  goalId?: string;
}

/** 「动态」视图：由 progress 映射，供桌面展示。 */
export interface GoalUpdate {
  title: string;
  content: string;
  evidenceRefs: string[];
  notifyMain: boolean;
  card?: {
    title: string;
    metrics: { label: string; value: string; target: string; note: string }[];
  };
  updateId: string;
  goalId: string;
  goalTitle: string;
  conversationId: string;
  runId: string;
  publishedAt: string;
}
