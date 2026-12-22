import type { ChatSnapshot } from '@hi-harness/contracts';
import { t } from '../../i18n/locale.js';

export function stepKind(name: string) {
  const key = name.toLowerCase().replace(/[_-]/g, '');
  if (/^(commandexecution|execcommand|exec|bash|shell|shellcommand|runcommand)$/.test(key))
    return 'command';
  if (/^(read|readfile|readtextfile|cat)$/.test(key)) return 'read';
  if (/^(edit|write|editfile|writefile|multiedit|filechange|applypatch)$/.test(key)) return 'edit';
  if (/^(search|grep|glob|find|rg|listfiles|searchfiles|filesearch)$/.test(key)) return 'search';
  if (/^(websearch|webfetch|searchweb|fetchurl)$/.test(key)) return 'web';
  return 'other';
}

type StepKind = ReturnType<typeof stepKind>;
type RunStep = {
  id: number;
  name: string;
  kind: StepKind;
  input: string;
  output: string;
  isError: boolean;
};

export function buildRunSteps(events: ChatSnapshot['events'] | undefined, runId: string) {
  const steps: RunStep[] = [];
  const pending = new Map<string, RunStep>();
  for (const row of events ?? []) {
    if (row.runId !== runId) continue;
    const event = row.event;
    if (event.type !== 'tool_started' && event.type !== 'tool_completed') continue;
    const { callId, name, sequence } = event;
    const start = event.type === 'tool_completed' && pending.get(callId);
    const step = start || {
      id: sequence,
      name,
      kind: stepKind(name),
      input: '',
      output: '',
      isError: false,
    };
    if (!start) steps.push(step);
    if (event.type === 'tool_started') {
      step.input = event.input ?? '';
      if (callId) pending.set(callId, step);
    } else {
      step.output = event.output ?? '';
      step.isError = Boolean(event.failed);
      pending.delete(callId);
    }
  }
  return steps;
}

function compact(text: string) {
  const line = text.trim().replace(/\s+/g, ' ');
  return line.length > 80 ? line.slice(0, 79) + '…' : line;
}

export function displayCommand(input: string) {
  let command = input.trim();
  if (command.startsWith('{')) {
    try {
      const data = JSON.parse(command);
      if (typeof data.description === 'string' && data.description.trim())
        return compact(data.description);
      const value = data.command ?? data.cmd;
      if (typeof value === 'string') command = value.trim();
    } catch {
      // A snapshot may contain truncated JSON.
    }
  }
  const wrapper = /^(?:\/\S*\/)?(?:ba|z|da)?sh\s+-(?:l?c|cl)\s+(['"])/.exec(command);
  if (wrapper) {
    // A bounded snapshot can end before the wrapper's closing quote.
    command = command.slice(wrapper[0].length);
    if (command.endsWith(wrapper[1]!)) command = command.slice(0, -1);
    if (wrapper[1] === '"') command = command.replace(/\\(["\\])/g, '$1');
  }
  let quote = '';
  let start = 0;
  for (let i = 0; i <= command.length; i++) {
    const char = command[i];
    if (char !== undefined) {
      if (char === '\\' && quote !== "'") {
        if (i + 1 < command.length) i++;
        continue;
      }
      if (quote) {
        if (char === quote) quote = '';
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === '&') {
        if (/[<>]/.test(command[i - 1] ?? '') || command[i + 1] === '>') continue;
      } else if (char !== ';' && char !== '\n') continue;
    }
    const statement = command.slice(start, i).trim();
    if (statement && !/^(cd|export)\s/.test(statement)) return compact(statement);
    start = i + 1;
  }
  return compact(command);
}

export function summarizeSteps(steps: readonly Pick<RunStep, 'kind'>[], total = steps.length) {
  const counts = new Map<Exclude<StepKind, 'other'>, number>();
  for (const { kind } of steps) {
    if (kind !== 'other') counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  let remaining = total;
  const parts = [...counts].slice(0, 2).map(([kind, count]) => {
    remaining -= count;
    return t(`desktop.sidechats.summary.${kind}${count === 1 ? 'One' : ''}`, { count });
  });
  if (remaining > 0) parts.push(t('desktop.sidechats.summary.other', { count: remaining }));
  return parts.join(t('desktop.sidechats.summary.separator'));
}
