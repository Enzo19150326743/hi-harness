import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuntimeModel } from '@hi-harness/contracts';
import { canUseModelSelection, currentModelChoice } from './model-catalog.js';

const providerModel = (provider: string, name = provider): RuntimeModel => ({
  id: 'shared-model',
  provider,
  name,
  source: 'native',
});

test('current model choices compare provider identity as well as model ID', () => {
  const providerA = providerModel('provider-a', 'Shared A');
  const providerB = providerModel('provider-b', 'Shared B');
  assert.equal(
    currentModelChoice([providerA, providerB], { id: 'shared-model', provider: 'provider-a' }),
    providerA,
  );
  assert.equal(
    currentModelChoice([providerB], { id: 'shared-model', provider: 'provider-a' }),
    undefined,
  );
});

test('a missing loaded model requires an explicit selection unless a run is active', () => {
  const current = { id: 'shared-model', provider: 'provider-a' };
  const listed = providerModel('provider-a');
  assert.equal(
    canUseModelSelection({
      active: false,
      kind: 'qwen-code',
      current,
      listed: undefined,
      modelCount: 1,
    }),
    false,
  );
  assert.equal(
    canUseModelSelection({ active: false, kind: 'qwen-code', current, listed, modelCount: 1 }),
    true,
  );
  assert.equal(
    canUseModelSelection({
      active: false,
      kind: 'qwen-code',
      current,
      listed: undefined,
      modelCount: 0,
    }),
    true,
  );
  assert.equal(
    canUseModelSelection({
      active: true,
      kind: 'qwen-code',
      current,
      listed: undefined,
      modelCount: 1,
    }),
    true,
  );
});
