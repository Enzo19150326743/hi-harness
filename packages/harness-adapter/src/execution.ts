import type { Observer } from './observation.js';
import type {
  UserInputRequest,
  UserInputAnswers,
  ApprovalDecision,
  ApprovalRequest,
  DriverExecution,
  DiagnosticConversation,
  RunEvent,
  RunHandle,
  RunReceipt,
  RunResult,
} from './api.js';

type Payload = RunEvent extends infer E
  ? E extends RunEvent
    ? Omit<E, 'runId' | 'sessionId' | 'sequence'>
    : never
  : never;
/** Per-connection delivery only. The product must persist events as it consumes them. */
export class Execution implements DriverExecution, RunHandle {
  readonly accepted: Promise<RunReceipt>;
  result!: Promise<RunResult>;
  dispatched = false;
  nativeRunId: string | null = null;
  ended = false;
  readonly controller = new AbortController();
  private sequence = 0;
  private bytes = 0;
  private droppedThrough = 0;
  private readonly buffer: RunEvent[] = [];
  private readonly waiters = new Set<() => void>();
  private readonly approvals = new Map<
    string,
    {
      resolve: (decision: ApprovalDecision) => void;
      submit?: (decision: ApprovalDecision) => Promise<void>;
      submitting?: boolean;
      request: ApprovalRequest;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly questions = new Map<
    string,
    {
      request: UserInputRequest;
      resolve: (answers: UserInputAnswers) => void;
    }
  >();
  private acknowledge!: (receipt: RunReceipt) => void;
  private rejectAcknowledgement!: (reason: unknown) => void;
  private acknowledged = false;
  private nativeStarted = false;
  constructor(
    readonly id: string,
    readonly sessionId: string,
    readonly nativeSessionId: string,
    private readonly userInputDeniedReason?: string,
    readonly diagnosticActivity?: string,
    readonly diagnosticConversation?: DiagnosticConversation,
  ) {
    this.accepted = new Promise((resolve, reject) => {
      this.acknowledge = resolve;
      this.rejectAcknowledgement = reject;
    });
    void this.accepted.catch(() => {});
  }
  private observeAccepted: ReturnType<Observer['interval']> | undefined;
  private observeFirstText: ReturnType<Observer['interval']> | undefined;

  observeDispatch(observer: Observer): void {
    const attributes = {
      'hh.native.session.id': this.nativeSessionId,
      'hh.run.id': this.id,
    };
    this.observeAccepted = observer.interval('dispatch.accept', attributes);
    this.observeFirstText = observer.interval('dispatch.first_text', attributes);
  }
  private firstText(text: string, source: string): void {
    if (!this.observeFirstText || text.length === 0) return;
    this.observeFirstText('completed', { 'hh.text.source': source });
    this.observeFirstText = undefined;
  }
  finishObservation(result?: RunResult): void {
    if (result?.status === 'completed') this.firstText(result.text, 'final_result');
    this.observeAccepted?.('unknown');
    this.observeAccepted = undefined;
    this.observeFirstText?.('unknown');
    this.observeFirstText = undefined;
  }
  private receipt(status: RunReceipt['status']): RunReceipt {
    return {
      runId: this.id,
      sessionId: this.sessionId,
      nativeSessionId: this.nativeSessionId,
      nativeRunId: this.nativeRunId,
      status,
    };
  }
  admitted(nativeRunId: string): void {
    if (this.ended || this.acknowledged) return;
    if (!nativeRunId) throw new Error('Native run identity required');
    this.nativeRunId = nativeRunId;
    this.acknowledged = true;
    const receipt = this.receipt('accepted');
    this.emit({ type: 'run.accepted', receipt });
    this.acknowledge(structuredClone(receipt));
  }
  started(nativeRunId: string): void {
    if (this.ended || this.nativeStarted) return;
    if (this.nativeRunId && this.nativeRunId !== nativeRunId)
      throw new Error('Native run identity changed');
    this.admitted(nativeRunId);
    this.nativeStarted = true;
    this.observeAccepted?.('completed');
    this.observeAccepted = undefined;
    this.emit({ type: 'run.started', nativeRunId });
  }
  emit(event: Payload): void {
    if (this.ended) return;
    if (event.type === 'text.delta' || event.type === 'text.replace')
      this.firstText(event.text, event.type);
    this.buffer.push(
      structuredClone({
        ...event,
        runId: this.id,
        sessionId: this.sessionId,
        sequence: ++this.sequence,
      }) as RunEvent,
    );
    this.bytes += Buffer.byteLength(JSON.stringify(this.buffer[this.buffer.length - 1]));
    while (this.buffer.length > 1024 || this.bytes > 4 * 1024 * 1024) {
      const dropped = this.buffer.shift()!;
      this.bytes -= Buffer.byteLength(JSON.stringify(dropped));
      this.droppedThrough = dropped.sequence;
    }
    for (const wake of this.waiters) wake();
  }
  async *events(
    options: { afterSequence?: number; signal?: AbortSignal } = {},
  ): AsyncIterable<RunEvent> {
    let cursor = options.afterSequence ?? 0;
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > this.sequence)
      throw new Error('Invalid event cursor');
    for (;;) {
      options.signal?.throwIfAborted();
      if (cursor < this.droppedThrough)
        throw new ExecutionEventGapError('Execution event gap; use the host event ledger');
      const next = this.buffer.find((event) => event.sequence > cursor);
      if (next) {
        cursor = next.sequence;
        yield structuredClone(next);
        continue;
      }
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.waiters.delete(wake);
          options.signal?.removeEventListener('abort', wake);
          resolve();
        };
        this.waiters.add(wake);
        options.signal?.addEventListener('abort', wake, { once: true });
        if (options.signal?.aborted) wake();
      });
    }
  }
  approve(
    request: ApprovalRequest,
    submit?: (decision: ApprovalDecision) => Promise<void>,
  ): Promise<ApprovalDecision> {
    if (this.ended || this.controller.signal.aborted) return Promise.resolve('deny');
    if (!request.id || this.approvals.has(request.id))
      throw new Error('Approval identity collision');
    const decision = new Promise<ApprovalDecision>((resolve) => {
      const pending: {
        resolve: typeof resolve;
        request: ApprovalRequest;
        submit?: (decision: ApprovalDecision) => Promise<void>;
        timer?: ReturnType<typeof setTimeout>;
      } = {
        resolve,
        request,
        ...(submit ? { submit } : {}),
      };
      if (request.expiresAt !== undefined) {
        pending.timer = setTimeout(
          () => this.expireApproval(request.id),
          Math.min(2147483647, Math.max(0, request.expiresAt - Date.now())),
        );
      }
      this.approvals.set(request.id, pending);
    });
    this.emit({ type: 'approval.requested', request });
    return decision;
  }
  respond(id: string, decision: ApprovalDecision | 'expired'): void | Promise<void> {
    const pending = this.approvals.get(id);
    if (!pending) throw new Error('Approval absent, expired or already answered');
    if (decision === 'allow-session' && pending.request.kind === 'resource')
      throw new Error('Resource approvals only accept allow or deny');
    const settle = () => {
      if (this.approvals.get(id) !== pending) return;
      this.approvals.delete(id);
      clearTimeout(pending.timer);
      this.emit({ type: 'approval.resolved', approvalId: id, decision });
      pending.resolve(decision === 'expired' ? 'deny' : decision);
    };
    if (decision === 'expired' || !pending.submit) {
      settle();
      return;
    }
    if (pending.submitting) throw new Error('Approval submission in progress');
    pending.submitting = true;
    // 远端接纳前保留待审批；提交失败向用户报告，不能提前宣布已继续执行。
    return pending
      .submit(decision)
      .then(settle)
      .finally(() => {
        pending.submitting = false;
      });
  }
  expireApproval(id: string): void {
    if (this.approvals.has(id)) this.respond(id, 'expired');
  }
  requestUserInput(request: UserInputRequest): Promise<UserInputAnswers> {
    if (this.ended || this.controller.signal.aborted) return Promise.resolve({});
    if (this.userInputDeniedReason) throw new UserInputDeniedError(this.userInputDeniedReason);
    if (this.questions.has(request.id)) throw new Error('User input identity collision');
    const answer = new Promise<UserInputAnswers>((resolve) => {
      this.questions.set(request.id, { request: structuredClone(request), resolve });
    });
    this.emit({ type: 'user-input.requested', request });
    return answer;
  }
  respondUserInput(id: string, answers: UserInputAnswers): void {
    const pending = this.questions.get(id);
    if (!pending) throw new Error('User input absent, expired or already answered');
    const ids = pending.request.questions.map((q) => q.id);
    if (
      !answers ||
      typeof answers !== 'object' ||
      Array.isArray(answers) ||
      Object.keys(answers).length !== ids.length ||
      ids.some(
        (id) =>
          !Object.hasOwn(answers, id) ||
          !Array.isArray(answers[id]?.answers) ||
          answers[id]!.answers.length > 1 ||
          answers[id]!.answers.some((a) => typeof a !== 'string' || !a.trim() || a.length > 32000),
      )
    )
      throw new Error('Invalid user input answers');
    this.questions.delete(id);
    this.emit({ type: 'user-input.resolved', requestId: id, reason: 'answered' });
    pending.resolve(structuredClone(answers));
  }
  expireUserInput(id: string): void {
    const pending = this.questions.get(id);
    if (!pending) return;
    this.questions.delete(id);
    this.emit({ type: 'user-input.resolved', requestId: id, reason: 'expired' });
    pending.resolve({});
  }
  denyPending(): void {
    for (const id of this.questions.keys()) this.expireUserInput(id);
    for (const id of this.approvals.keys()) this.expireApproval(id);
  }
  finish(result: RunResult): RunResult {
    if (!this.acknowledged) {
      this.nativeRunId = result.nativeId || null;
      this.acknowledged = true;
      this.acknowledge(this.receipt('unknown'));
    }
    this.denyPending();
    this.emit({ type: result.status === 'unknown' ? 'run.unknown' : 'run.finished', result });
    this.end();
    return result;
  }
  reject(error: unknown): never {
    this.rejectAcknowledgement(error);
    this.denyPending();
    this.emit({ type: 'run.rejected', outcomeUnknown: this.dispatched });
    this.end();
    throw error;
  }
  private end(): void {
    this.ended = true;
    for (const wake of this.waiters) wake();
  }
}

export class ExecutionEventGapError extends Error {}

/** Only an explicit host denial may be returned verbatim to the native caller. */
export class UserInputDeniedError extends Error {}
