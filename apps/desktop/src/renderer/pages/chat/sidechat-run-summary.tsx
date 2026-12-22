import { useEffect, useMemo, useState } from 'react';
import type { ChatSnapshot, ConversationRunSummary, SidechatSummary } from '@hi-harness/contracts';
import { t } from '../../i18n/locale.js';
import { buildRunSteps, displayCommand, summarizeSteps } from './sidechat-run-steps.js';
import { runToolLabel } from './run-progress.js';
import { Icon } from '../../ui/components.js';

const stepIcons = {
  command: 'terminal',
  read: 'file',
  edit: 'edit',
  search: 'search',
  web: 'globe',
  other: 'wrench',
} as const;

function RunHeading({ run }: { run: ConversationRunSummary | undefined }) {
  const start = Date.parse(run?.startedAt ?? '');
  const running = run?.status === 'running';
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running || !Number.isFinite(start)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, start]);
  const elapsed = ((running ? now : Date.parse(run?.endedAt ?? '')) - start) / 1000;
  const status =
    run?.status === 'failed'
      ? t('desktop.chat.failed')
      : run?.status === 'cancelled'
        ? t('desktop.graph.cancelled')
        : '';
  if (!Number.isFinite(elapsed) || elapsed < 0)
    return (
      status || (running ? t('desktop.chat.running') : t('desktop.sidechats.executionDetails'))
    );
  if (running) return t('desktop.sidechats.workingFor', { seconds: Math.floor(elapsed) });
  const worked = t('desktop.sidechats.worked', { seconds: elapsed.toFixed(1) });
  return status ? worked + ' · ' + status : worked;
}

export function ManagedSidechatRunSummary({
  events,
  run,
  runId,
  harnessIcon,
  harnessName,
  onOpenTrace,
}: {
  events: ChatSnapshot['events'] | undefined;
  run?: ConversationRunSummary | undefined;
  runId: string;
  harnessIcon?: string | undefined;
  harnessName?: string | undefined;
  onOpenTrace(): void;
}) {
  const steps = useMemo(() => buildRunSteps(events, runId), [events, runId]);
  const summary = summarizeSteps(steps, Math.max(run?.toolCalls ?? 0, steps.length));
  const errorCount = Math.max(run?.failedToolCalls ?? 0, steps.filter((s) => s.isError).length);
  const [open, setOpen] = useState<boolean>();
  const expanded = steps.length > 0 && (open ?? run?.status === 'failed');

  return (
    <div className="sidechat-t3-worked">
      <button
        type="button"
        className="sidechat-t3-worked-toggle"
        aria-expanded={steps.length ? expanded : undefined}
        onClick={() => (steps.length > 0 ? setOpen(!expanded) : onOpenTrace())}
      >
        {harnessIcon && (
          <img className="sidechat-t3-worked-icon" src={harnessIcon} alt={harnessName ?? ''} />
        )}
        <span>
          <RunHeading run={run} />
        </span>
        {errorCount > 0 && (
          <span className="sidechat-t3-failures">
            {t('desktop.sidechats.errors', { count: errorCount })}
          </span>
        )}
        <Icon name="chevron" />
      </button>
      {summary && <div className="sidechat-t3-summary">{summary}</div>}
      {expanded && (
        <div className="sidechat-t3-worked-steps">
          {steps.map((step) => (
            <RunStepRow key={step.id} step={step} />
          ))}
          <button type="button" className="sidechat-t3-worked-more" onClick={onOpenTrace}>
            {t('desktop.chat.viewTrace')} ›
          </button>
        </div>
      )}
    </div>
  );
}

function RunStepRow({ step }: { step: ReturnType<typeof buildRunSteps>[number] }) {
  const [open, setOpen] = useState(false);
  const { name, kind, input, output, isError } = step;
  const hasDetails = Boolean(input || output);
  return (
    <>
      <button
        type="button"
        className={`sidechat-t3-worked-step${isError ? ' is-error' : ''}`}
        disabled={!hasDetails}
        aria-expanded={hasDetails ? open : undefined}
        onClick={() => setOpen(!open)}
      >
        <Icon name={stepIcons[kind]} />
        <span className="sidechat-t3-worked-step-name">{runToolLabel(name, input)}</span>
        {input && (
          <span className="sidechat-t3-worked-step-arg">
            {kind === 'command' ? displayCommand(input) : input}
          </span>
        )}
      </button>
      {open && input && (
        <pre tabIndex={0} aria-label={t('desktop.developerTools.input')}>
          {input}
        </pre>
      )}
      {open && output && (
        <pre tabIndex={0} aria-label={t('desktop.developerTools.output')}>
          {output}
        </pre>
      )}
    </>
  );
}

export function SidechatDrilldownLinks({
  text,
  sidechats,
  onOpen,
}: {
  text: string;
  sidechats: readonly SidechatSummary[];
  onOpen(conversationId: string): Promise<ChatSnapshot | void>;
}) {
  const [openingId, setOpeningId] = useState<string | null>(null);
  if (!text || !sidechats.length) return null;
  const titleCounts = new Map<string, number>();
  for (const session of sidechats) {
    const title = session.title.trim();
    titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }
  const matched = sidechats.filter((s) => {
    const title = s.title.trim();
    return (
      text.includes(s.conversationId) ||
      (title.length >= 2 && titleCounts.get(title) === 1 && text.includes(title))
    );
  });
  if (!matched.length) return null;

  return (
    <div className="message-reference-chips">
      {matched.slice(0, 4).map((s) => {
        const harness = s.sourceLabel ?? s.runtimeKind ?? '';
        return (
          <button
            key={s.conversationId}
            type="button"
            className="chat-reference-chip main-sidechat-index-chip"
            disabled={openingId === s.conversationId}
            onClick={async () => {
              setOpeningId(s.conversationId);
              try {
                await onOpen(s.conversationId);
              } finally {
                setOpeningId(null);
              }
            }}
          >
            {s.status === 'running' && (
              <span className="sidechat-status-dot is-running" aria-hidden="true" />
            )}
            <span className="chat-reference-title">{s.title}</span>
            {harness && <span className="chat-reference-source">{harness}</span>}
            {s.autoSettled && (
              <span className="chat-reference-source">{t('desktop.sidechats.settled')}</span>
            )}
            <Icon name="chevron" />
          </button>
        );
      })}
    </div>
  );
}
