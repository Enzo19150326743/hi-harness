import { createHash } from 'node:crypto';

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

const cleared = 'The previous runtime instructions no longer apply.';
const revised = 'Replace the previous runtime instructions with the following.\n';
const prefix = 'Runtime instructions:\n';
const marker = /^\[hi-harness instructions chars (\d+)\]\n/;

// Both agents join ACP text blocks into one native user message. Delimit the host
// block so a shorter revision cannot match the prefix of an older instruction.
export function recordedInstructions(text: string) {
  if (!text.startsWith(prefix)) return;
  const block = text.slice(prefix.length);
  if (block.startsWith(cleared + '\n\n'))
    return { hash: empty, end: prefix.length + cleared.length + 2 };
  const offset = prefix.length + (block.startsWith(revised) ? revised.length : 0);
  const match = marker.exec(text.slice(offset));
  if (!match) return;
  const start = offset + match[0].length;
  const end = start + Number(match[1]);
  if (end === start || !Number.isSafeInteger(end) || !text.startsWith('\n\n', end)) return;
  return { hash: digest(text.slice(start, end)), end: end + 2 };
}

export interface InstructionReceipt {
  delivered?: string;
  pending?: { runId: string; hash: string };
}

const empty = digest('');

export class AcpInstructions {
  private requested: string;

  constructor(
    private text: string,
    readonly receipt: InstructionReceipt = {},
  ) {
    this.requested = digest(text);
  }

  set(text: string) {
    if (this.text === text) return;
    this.text = text;
    this.requested = digest(text);
  }

  begin(runId: string): string {
    const { delivered, pending } = this.receipt;
    // Only the latest dispatch may still confirm an uncertain delivery.
    delete this.receipt.pending;
    // Skip only when no unconfirmed change could still have been persisted.
    // An empty prompt stays silent on a fresh session.
    if (!pending && (delivered === this.requested || (!delivered && !this.text))) return '';
    this.receipt.pending = { runId, hash: this.requested };
    if (!this.text) return prefix + cleared + '\n\n';
    const change = delivered && delivered !== empty ? revised : '';
    return (
      prefix +
      change +
      '[hi-harness instructions chars ' +
      this.text.length +
      ']\n' +
      this.text +
      '\n\n'
    );
  }

  compact() {
    delete this.receipt.delivered;
    delete this.receipt.pending;
  }
}

export function confirmInstructions(receipt: InstructionReceipt | undefined, runId: string) {
  if (receipt?.pending?.runId !== runId) return;
  receipt.delivered = receipt.pending.hash;
  delete receipt.pending;
}
