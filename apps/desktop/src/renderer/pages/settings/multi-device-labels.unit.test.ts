import assert from 'node:assert/strict';
import test from 'node:test';
import { deviceLabels, labeledDevices } from './multi-device-labels.js';

test('Apple hardware identifiers resolve to model names across generations and variants', () => {
  for (const [deviceName, expected] of [
    ['iPhone14,2', 'iPhone 13 Pro'],
    ['iPhone16,1', 'iPhone 15 Pro'],
    ['iPhone17,3', 'iPhone 16'],
    ['iPhone18,4', 'iPhone Air'],
    ['iPhone19,2', 'iPhone 18 Pro'],
    ['iPhone19,3', 'iPhone 18 Pro Max'],
    ['iPhone19,7', 'iPhone 18 Pro Max'],
    ['iPhone19,4', 'iPhone Duo'],
    ['iPad13,19', 'iPad 10'],
    ['iPad16,8', 'iPad Air 11″ (M4)'],
    ['iPad17,4', 'iPad Pro 13″ (M5)'],
    ['iPad19,2', 'iPad mini (A20 Pro)'],
  ] as const) {
    assert.equal(deviceLabels({ deviceName }).name, expected, deviceName);
  }
});

test('the resolved model appears once, whether the client reports a name, an ID or both', () => {
  for (const deviceName of ['iPhone19,2', 'iPhone 18 Pro']) {
    assert.deepEqual(deviceLabels({ deviceName, deviceModel: 'iPhone19,2' }), {
      name: 'iPhone 18 Pro',
      model: undefined,
    });
  }
  assert.deepEqual(deviceLabels({ deviceName: 'Desk', deviceModel: 'iPad14,1' }), {
    name: 'Desk',
    model: 'iPad mini 6',
  });
});

test('aliases stay literal and a name-only identifier can still supply the model', () => {
  assert.deepEqual(deviceLabels({ alias: 'Work', deviceName: 'iPhone19,2' }), {
    name: 'Work',
    model: 'iPhone 18 Pro',
  });
  assert.equal(deviceLabels({ alias: 'iPhone19,2', deviceName: 'Phone' }).name, 'iPhone19,2');
});

test('unknown IDs, custom names and other devices are preserved verbatim', () => {
  for (const value of ['iPhone19,99', 'iPad99,1', 'My iPhone19,2', 'Pixel 9', 'constructor']) {
    assert.equal(deviceLabels({ deviceName: value }).name, value);
    assert.equal(deviceLabels({ deviceName: 'Desk', deviceModel: value }).model, value);
  }
});

test('only matching iOS labels get a device suffix', () => {
  const phone = { platform: 'ios' as const, deviceName: 'iPhone19,2' };
  const rows = labeledDevices([
    { ...phone, deviceId: 'device-123456' },
    { ...phone, deviceId: 'device-987654', deviceName: 'iPhone 18 Pro' },
    { platform: 'web', deviceId: 'browser', deviceName: 'iPhone 18 Pro' },
  ]);
  assert.deepEqual(
    rows.map(({ label }) => label),
    ['iPhone 18 Pro · 123456', 'iPhone 18 Pro · 987654', 'iPhone 18 Pro'],
  );
});
