import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractFirstActionableHttpLink,
  formatHumanTaskCreatedNotice,
} from '../dist/bootstrap/goals/human-task-notice.js';
import { isLegacyGoalCheckinInstruction } from '../dist/bootstrap/schedules/default-schedule-text.js';
import { createPromptService } from '../../../packages/prompts/dist/index.js';

test('extractFirstActionableHttpLink extracts first safe http(s) Markdown link and skips images and credentials', () => {
  assert.equal(
    extractFirstActionableHttpLink(
      'See ![preview](https://cdn.example.com/p.png), [Local](/tmp/a.md), [Creds](https://user:pass@secret.example.com/x), [Token](https://example.com/a?access_token=123), and [Open PR](https://github.com/org/repo/pull/42).',
    ),
    'https://github.com/org/repo/pull/42',
  );
  assert.equal(
    extractFirstActionableHttpLink('Check [Spec](https://en.wikipedia.org/wiki/Foo_(bar))'),
    'https://en.wikipedia.org/wiki/Foo_%28bar%29',
  );
  assert.equal(
    extractFirstActionableHttpLink('Check [Angle](<https://docs.example.com/page?id=1>)'),
    'https://docs.example.com/page?id=1',
  );
  assert.equal(
    extractFirstActionableHttpLink('Only [Local](/Users/alice/report.md) and plain text.'),
    undefined,
  );
});

test('formatHumanTaskCreatedNotice formats concise single-line zh-CN and en notices', () => {
  const zh = formatHumanTaskCreatedNotice({
    task: {
      title: '确认发布清单\n并回复',
      description: '请查看 [发布单](https://example.com/release/9) 确认。',
      dueAt: '2026-12-25T15:00:00+08:00',
    },
    goalTitle: '版本发布',
    locale: 'zh-CN',
    timezone: 'Asia/Shanghai',
  });
  assert.equal(
    zh,
    '已记待办「确认发布清单 并回复」（版本发布 · 截止 12-25 15:00 · [去处理](https://example.com/release/9)）',
  );
  assert.doesNotMatch(zh, /\n/);

  const zhMinimal = formatHumanTaskCreatedNotice({
    task: {
      title: '给老板发周报',
      description: '周五下班前整理发出。',
      dueAt: null,
    },
    goalTitle: '团队周报',
    locale: 'zh-CN',
    timezone: 'Asia/Shanghai',
  });
  assert.equal(zhMinimal, '已记待办「给老板发周报」（团队周报）');

  const en = formatHumanTaskCreatedNotice({
    task: {
      title: 'Review release checklist',
      description: 'Open [Release #9](https://example.com/release/9) to approve.',
      dueAt: '2026-12-25T15:00:00+08:00',
    },
    goalTitle: 'Release tracking',
    locale: 'en',
    timezone: 'Asia/Shanghai',
  });
  assert.equal(
    en,
    'New to-do: "Review release checklist" (Release tracking · due 12-25 15:00 · [Open](https://example.com/release/9))',
  );
  assert.doesNotMatch(en, /\n/);
});

test('isLegacyGoalCheckinInstruction recognizes unmodified 1.0.0 and 1.1.0 instructions in zh-CN and en', async () => {
  const prompts = createPromptService();
  const goal = { goalId: 'goal-1', workspace: '/tmp/goals/goal-1' };
  const conversationId = 'conv-1';
  for (const version of ['1.0.0', '1.1.0']) {
    for (const id of ['schedule.goal-checkin', 'schedule.goal-checkin.en']) {
      const { text } = await prompts.render({
        id,
        version,
        variables: { ...goal, conversationId, timezone: 'Asia/Shanghai' },
      });
      assert.equal(
        await isLegacyGoalCheckinInstruction(text.trim(), conversationId, goal),
        true,
        `${id}@${version} should be recognized as legacy`,
      );
    }
  }
  const current = await prompts.render({
    id: 'schedule.goal-checkin',
    version: '1.2.0',
    variables: { ...goal, conversationId, timezone: 'Asia/Shanghai' },
  });
  assert.equal(
    await isLegacyGoalCheckinInstruction(current.text.trim(), conversationId, goal),
    false,
  );
  assert.equal(
    await isLegacyGoalCheckinInstruction(
      '按计划时区 Asia/Shanghai，只检查我指定的自定义来源。',
      conversationId,
      goal,
    ),
    false,
  );
});
