import { randomUUID } from 'node:crypto';
import type {
  ClientConnection,
  JsonRpcId,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionUpdate,
} from '@agentclientprotocol/sdk/unstable';
import type { DriverExecution, Snapshot } from './api.js';
import { traceText } from './extension.js';

/** ACP v1 associates updates with a session and permits one pending prompt per session. */
export class AcpTurn {
  readonly id = randomUUID();
  readonly output: string[] = [];
  readonly observation = new AbortController();
  private readonly completedTools = new Set<string>();
  private readonly tools = new Map<string, string>();
  private readonly approvals = new Set<string>();
  private cancellation?: Promise<void>;
  private deadline?: NodeJS.Timeout;
  private finished = false;
  received = false;

  constructor(
    private readonly connection: ClientConnection,
    private readonly sessionId: string,
    private readonly timeoutMs: number,
    private readonly execution?: DriverExecution,
    private readonly permissionMode?: Snapshot['permission'],
  ) {}

  cancel(): Promise<void> {
    if (!this.cancellation) {
      // The notification itself has no response. Keep observing the original prompt.
      this.deadline = setTimeout(() => this.observation.abort(), this.timeoutMs);
      this.cancelApprovals();
      this.cancellation = this.connection.agent.notify('session/cancel', {
        sessionId: this.sessionId,
      });
    }
    return this.cancellation;
  }

  compacted() {
    this.execution?.emit({ type: 'context.compacted' });
  }

  update(update: SessionUpdate): void {
    // Configuration and session metadata alone do not acknowledge a prompt.
    if (
      [
        'usage_update',
        'agent_message_chunk',
        'agent_thought_chunk',
        'plan',
        'tool_call',
        'tool_call_update',
      ].includes(update.sessionUpdate)
    )
      this.received = true;
    if (update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'plan') {
      this.execution?.started(this.id);
      return;
    }
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      this.execution?.started(this.id);
      this.output.push(update.content.text);
      this.execution?.emit({ type: 'text.delta', itemId: this.id, text: update.content.text });
      return;
    }
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return;
    this.execution?.started(this.id);
    const id = update.toolCallId;
    if (this.completedTools.has(id)) return;
    const name = update.name ?? update.title ?? this.tools.get(id) ?? update.kind ?? 'tool';
    if (!this.tools.has(id)) {
      const input = traceText(update.rawInput);
      this.execution?.emit({
        type: 'tool.started',
        callId: id,
        source: 'native',
        name,
        ...(input ? { input } : {}),
      });
    }
    this.tools.set(id, name);
    if (update.status === 'completed' || update.status === 'failed') {
      this.completedTools.add(id);
      const output = traceText(update.rawOutput ?? update.content);
      this.execution?.emit({
        type: 'tool.completed',
        callId: id,
        source: 'native',
        name,
        failed: update.status === 'failed',
        ...(output ? { output } : {}),
      });
    }
  }

  async permission(
    requestId: JsonRpcId,
    params: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse> {
    const cancelled = { outcome: { outcome: 'cancelled' as const } };
    if (!this.execution || this.cancellation || signal.aborted || this.finished) return cancelled;
    this.received = true;
    if (this.permissionMode === 'full') {
      const once = params.options.find((option) => option.kind === 'allow_once');
      return once ? { outcome: { outcome: 'selected', optionId: once.optionId } } : cancelled;
    }
    const { toolCall } = params;
    const id = this.id + '/' + JSON.stringify(requestId);
    this.execution.started(this.id);
    this.approvals.add(id);
    const expire = () => this.execution?.expireApproval(id);
    signal.addEventListener('abort', expire, { once: true });
    try {
      const input = traceText(toolCall.rawInput);
      const decision = await this.execution.approve({
        id,
        source: 'native',
        scope: 'run',
        continuation: 'same-run',
        kind: 'tool',
        callId: toolCall.toolCallId,
        details: { title: toolCall.title ?? toolCall.kind ?? 'Tool', ...(input ? { input } : {}) },
      });
      if (signal.aborted || this.cancellation || this.finished) return cancelled;
      // ACP's allow_always can persist beyond this session. Only grant the current call.
      const choice = params.options.find((option) =>
        decision === 'deny' ? option.kind === 'reject_once' : option.kind === 'allow_once',
      );
      return choice ? { outcome: { outcome: 'selected', optionId: choice.optionId } } : cancelled;
    } finally {
      signal.removeEventListener('abort', expire);
      this.approvals.delete(id);
    }
  }

  private cancelApprovals() {
    for (const id of this.approvals) this.execution?.expireApproval(id);
  }

  finish() {
    this.finished = true;
    clearTimeout(this.deadline);
    this.cancelApprovals();
  }
}
