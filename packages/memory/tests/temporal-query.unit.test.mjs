import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeQuery, recallAgeWeight, resolveTimeLiteral } from '../dist/time.js';

const range = (from, to, precision) => ({ from, to, precision });

test('absolute literals resolve without an anchor; invalid calendar dates do not', () => {
  assert.deepEqual(resolveTimeLiteral('2026-11-06'), range('2026-11-06', '2026-11-07', 'day'));
  assert.deepEqual(resolveTimeLiteral('2026年11月6日'), range('2026-11-06', '2026-11-07', 'day'));
  assert.deepEqual(resolveTimeLiteral('2026年12月'), range('2026-12-01', '2027-01-01', 'month'));
  assert.deepEqual(resolveTimeLiteral('2026年'), range('2026-01-01', '2027-01-01', 'year'));
  assert.equal(resolveTimeLiteral('2026-02-31'), undefined);
  assert.equal(resolveTimeLiteral('11月6日'), undefined, 'a missing year needs an anchor');
  assert.equal(resolveTimeLiteral('昨天'), undefined, 'relative words need an anchor');
});

test('relative literals resolve against the anchor with Monday-based weeks', () => {
  const anchor = '2026-11-11'; // Wednesday
  assert.deepEqual(resolveTimeLiteral('昨天', anchor), range('2026-11-10', '2026-11-11', 'day'));
  assert.deepEqual(resolveTimeLiteral('前天', anchor), range('2026-11-09', '2026-11-10', 'day'));
  assert.deepEqual(resolveTimeLiteral('上周', anchor), range('2026-11-02', '2026-11-09', 'week'));
  assert.deepEqual(resolveTimeLiteral('本周', anchor), range('2026-11-09', '2026-11-16', 'week'));
  assert.deepEqual(resolveTimeLiteral('下周一', anchor), range('2026-11-16', '2026-11-17', 'day'));
  assert.deepEqual(resolveTimeLiteral('上周五', anchor), range('2026-11-06', '2026-11-07', 'day'));
  assert.deepEqual(
    resolveTimeLiteral('11月13日', anchor),
    range('2026-11-13', '2026-11-14', 'day'),
  );
  assert.deepEqual(resolveTimeLiteral('三天前', anchor), range('2026-11-08', '2026-11-09', 'day'));
  assert.deepEqual(
    resolveTimeLiteral('最近7天', anchor),
    range('2026-11-05', '2026-11-12', 'range'),
  );
  assert.deepEqual(
    resolveTimeLiteral('last week', anchor),
    range('2026-11-02', '2026-11-09', 'week'),
  );
  assert.deepEqual(
    resolveTimeLiteral('上个月', '2026-01-15'),
    range('2025-12-01', '2026-01-01', 'month'),
  );
  assert.deepEqual(
    resolveTimeLiteral('两个月前', '2026-01-15'),
    range('2025-11-01', '2025-12-01', 'month'),
  );
  assert.deepEqual(
    resolveTimeLiteral('周五', anchor),
    range('2026-11-13', '2026-11-14', 'day'),
    'a bare weekday is the next such day',
  );
  assert.deepEqual(resolveTimeLiteral('周三', anchor), range('2026-11-11', '2026-11-12', 'day'));
  assert.deepEqual(resolveTimeLiteral('周一', anchor), range('2026-11-16', '2026-11-17', 'day'));
});

test('query analysis finds the time window and intent flags deterministically', () => {
  const now = '2026-11-11T09:00:00+08:00';
  assert.deepEqual(analyzeQuery('总结下我今天干了啥', { now }), {
    current: false,
    history: false,
    causal: false,
    timeWindow: { ...range('2026-11-11', '2026-11-12', 'day'), source: 'query', literal: '今天' },
  });
  assert.deepEqual(analyzeQuery('为什么 OPS-217 改期了', { now }), {
    current: false,
    history: false,
    causal: true,
  });
  assert.equal(analyzeQuery('现在的负责人是谁', { now }).current, true);
  const history = analyzeQuery('之前的负责人是谁，现在改成谁了', { now });
  assert.equal(history.history, true);
  assert.equal(history.current, false, 'a history question keeps superseded facts');
  assert.deepEqual(
    analyzeQuery('上周的会', { now, timeWindow: { from: '2026-10-01', to: '2026-10-02' } })
      .timeWindow,
    { from: '2026-10-01', to: '2026-10-02', precision: 'range', source: 'request' },
  );
  assert.equal(analyzeQuery('DAU 口径', { now }).timeWindow, undefined);
});

test('query ranges include both endpoints and keep the matched text', () => {
  const now = '2026-11-11T09:00:00+08:00';
  for (const [query, literal, from, to] of [
    ['总结上周五到本周一的会议', '上周五到本周一', '2026-11-06', '2026-11-10'],
    ['查 2026-11-05 至 2026-11-07 的记录', '2026-11-05 至 2026-11-07', '2026-11-05', '2026-11-08'],
    ['11月6日～11月9日', '11月6日~11月9日', '2026-11-06', '2026-11-10'],
  ]) {
    assert.deepEqual(analyzeQuery(query, { now }).timeWindow, {
      ...range(from, to, 'range'),
      source: 'query',
      literal,
    });
  }
});

test('separate dates and invalid ranges keep the first query date', () => {
  const now = '2026-11-11T09:00:00+08:00';
  for (const query of [
    '昨天和今天',
    '昨天到前天',
    '昨天到2026-02-30',
    '昨天到11月31',
    '昨天到公司，今天回家',
  ]) {
    assert.deepEqual(analyzeQuery(query, { now }).timeWindow, {
      ...range('2026-11-10', '2026-11-11', 'day'),
      source: 'query',
      literal: '昨天',
    });
  }
});

test('chrono-node fallback resolves English relative weekdays, months and backward spans', () => {
  assert.deepEqual(
    analyzeQuery('I received a piece of jewelry last Saturday from whom?', {
      now: '2023-03-09T15:47:00Z',
    }).timeWindow,
    {
      from: '2023-03-04',
      to: '2023-03-05',
      precision: 'day',
      source: 'query',
      literal: 'last Saturday',
    },
  );
  assert.deepEqual(
    analyzeQuery('What trips did I take in the past three months?', {
      now: '2023-06-01T10:00:00Z',
    }).timeWindow,
    {
      from: '2023-03-01',
      to: '2023-06-02',
      precision: 'range',
      source: 'query',
      literal: 'past three months',
    },
  );
  assert.deepEqual(
    analyzeQuery('What sports events did I watch in January?', {
      now: '2023-01-30T10:00:00Z',
    }).timeWindow,
    {
      from: '2023-01-01',
      to: '2023-02-01',
      precision: 'month',
      source: 'query',
      literal: 'January',
    },
  );
  assert.deepEqual(
    analyzeQuery('Which event did I mention two weeks ago?', {
      now: '2023-07-01T10:00:00Z',
    }).timeWindow,
    {
      from: '2023-06-17',
      to: '2023-06-18',
      precision: 'day',
      source: 'query',
      literal: 'two weeks ago',
    },
  );
});

test('recallAgeWeight uses 14-day grace, 30-day half-life, and stays bounded within [0.85, 1]', () => {
  const now = Date.parse('2026-12-15T00:00:00Z');
  assert.equal(recallAgeWeight('2026-12-15T00:00:00Z', now), 1);
  assert.equal(recallAgeWeight('2026-12-01T00:00:00Z', now), 1, '14 days stays in grace period');
  const at44Days = recallAgeWeight('2026-11-01T00:00:00Z', now);
  assert.ok(Math.abs(at44Days - 0.925) < 1e-6, `expected ~0.925 at 44d, got ${at44Days}`);
  const at365Days = recallAgeWeight('2025-12-15T00:00:00Z', now);
  assert.ok(at365Days >= 0.85 && at365Days < 0.851, `expected floor near 0.85, got ${at365Days}`);
});
