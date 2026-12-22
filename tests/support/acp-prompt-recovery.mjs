import assert from 'node:assert/strict';

// Exercise the driver directly. Harness keeps a run with an unknown outcome
// locked until reconciliation, independently of instruction delivery.
export async function closeAfterPartialReply(driver, nativeId, failure) {
  if (failure === 'disconnect') {
    const result = await driver.run(nativeId, 'partial-disconnect');
    assert.equal(result.status, 'unknown');
    assert.equal(result.text, 'Partial reply');
    await driver.close(nativeId);
    return;
  }

  const controller = new AbortController();
  const run = driver.run(nativeId, 'ignore-cancel', undefined, controller.signal);
  controller.abort();
  const result = await run;
  assert.equal(result.status, 'unknown');
  assert.equal(result.failureReason, 'runtime_timeout');
  assert.equal(result.text, 'Fixture response');
  await driver.close(nativeId);

  // Let the peer settle the outstanding RPC before rebinding the session.
  const neighbor = await driver.create({ systemPrompt: '', tools: [] });
  assert.equal((await driver.run(neighbor, 'settle-neighbor')).status, 'completed');
  await driver.close(neighbor);
}
