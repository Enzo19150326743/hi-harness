import { createCodexInferenceConnection } from '../../../../../apps/runtime-service/dist/codex-inference.js';
import { runHarnessInference } from '../../../../execution/dist/index.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export async function infer(prompt, model = 'gpt-6-luna', signal) {
  const cwd = mkdtempSync(join(tmpdir(), 'recall-eval-'));
  const harness = createCodexInferenceConnection({
    cwd,
    disableMcpServers: true,
    timeoutMs: 120000,
  });
  let usage;
  const start = performance.now();
  try {
    const res = await runHarnessInference(
      harness,
      { prompt, model, provider: 'openai', signal: signal ?? AbortSignal.timeout(120000) },
      (u) => (usage = u),
    );
    if (res.status !== 'completed') throw Error(res.failureReason || res.status);
    return { text: res.text, usage: res.usage ?? usage, ms: Math.round(performance.now() - start) };
  } finally {
    await harness.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
}
