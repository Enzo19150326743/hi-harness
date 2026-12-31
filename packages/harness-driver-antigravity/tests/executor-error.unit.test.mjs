import assert from 'node:assert/strict';
import test from 'node:test';
import { networkFailure, missingPlanModel } from '../dist/adapters/antigravity-executor-error.js';

test('only a complete agy network frame reports a non-replayable failure', () => {
  const message = 'There was a network issue connecting to the server, please try again.';
  const frame = '\n⚠ ' + message + '\n';
  for (const text of [frame, frame.replaceAll('\n', '\r\n')]) {
    assert.equal(networkFailure(text), message);
    assert.equal(missingPlanModel.matches(text), false);
  }
  for (const text of [
    message,
    frame.trim(),
    '\n' + frame,
    frame + '\n',
    'Example:' + frame,
    frame + 'Try later.',
    frame.replace('server, ', 'server,\n \n'),
  ]) {
    assert.equal(networkFailure(text), undefined);
  }
});
