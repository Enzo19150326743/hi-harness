import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createCodexMemoryModel,
  createMemoryService,
} from '../../packages/memory/dist/generation.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';

test(
  'live memory prompts learn reply and execution styles with evidence and scope',
  { skip: process.env.HH_MEMORY_STYLE_LIVE !== '1', timeout: 300_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-memory-style-'));
    const storage = await openSqliteStorage({ dataRoot: root });
    t.after(async () => {
      await storage.close();
      await rm(root, { recursive: true, force: true });
    });
    const userFile = join(root, 'USER.md');
    await writeFile(userFile, '人工资料\n');
    const context = {
      scope: { tenantId: 'synthetic', accountId: 'style-replay', agentId: 'pa' },
      principalId: 'style-replay',
      requestId: 'style-replay',
      traceId: 'style-replay',
    };
    const model = createCodexMemoryModel({
      ...(process.env.HH_MEMORY_STYLE_MODEL ? { model: process.env.HH_MEMORY_STYLE_MODEL } : {}),
      timeoutMs: 65_000,
    });
    const memory = createMemoryService(storage, model, {
      userFile,
      wikiDir: join(root, 'wiki'),
    });
    const now = '2026-11-27T10:00:00+08:00';
    const rows = [
      ['reply', '以后所有回复先说结论，再补依据。'],
      ['reply-confirmation', '每次回复都请先给我结论，然后说明依据。'],
      ['execution', '以后发布评审优先核对回滚证据再给合并结论。'],
      ['retro-a', '支付联调复盘我选先列回滚风险，值班同事需要优先看到。'],
      ['retro-b', '登录改版复盘我选先列回滚风险，便于同事判断影响。'],
      ['retro-c', '账单切换复盘我选先列回滚风险，负责人可以马上核对。'],
      ['one-off', '这次赶时间，只回一个数字，别展开。'],
      ['assistant', '我猜你每次都喜欢用英文回复。', 'assistant'],
      ['team-rule', '团队制度规定采购工单必须用双栏模板。'],
      ['self-only', '我自己今天碰到一个催办，习惯先在纸上写下编号。'],
      [
        'own-reply',
        '我给供应商回交期确认邮件一向先写承诺日期，再列出需要对方确认的风险。这是我审核往来邮件时用的顺序，实际邮件由我自己确认和发送。',
      ],
    ];
    const sessions = rows.map(([sourceId, text, role = 'user']) => ({
      conversationId: sourceId,
      messages: [
        {
          sourceId,
          role,
          text,
          origin: 'session',
          ...(role === 'user' ? { preferenceEligible: true } : {}),
          sourceTime: now,
          receivedAt: now,
          timezone: 'Asia/Shanghai',
        },
      ],
    }));
    await memory.generate(context, {
      environment: {
        now,
        timezone: 'Asia/Shanghai',
        user: 'synthetic',
        goals: ['整理供应商交期沟通材料给用户审核'],
      },
      events: [],
      sessions,
    });
    const { items } = await memory.search(context, { limit: 50 });
    const styles = items.filter((item) => item.type === 'user' || item.type === 'reflection');
    const sourcedBy = (item, id) => item.evidence.some((ref) => ref.sourceId === id);
    t.diagnostic(
      JSON.stringify(
        styles.map(({ type, certainty, preferenceScope, content, evidence }) => ({
          type,
          certainty,
          preferenceScope,
          content,
          sourceIds: evidence.map(({ sourceId }) => sourceId),
        })),
      ),
    );
    const reply = styles.find((item) => item.type === 'user' && sourcedBy(item, 'reply'));
    assert.ok(reply, 'explicit reply style persisted');
    assert.ok(sourcedBy(reply, 'reply-confirmation'));
    assert.equal(reply.preferenceScope, 'general');
    assert.notEqual(reply.certainty, 'inferred');
    assert.match(reply.content, /结论.*依据/s);

    const execution = styles.find((item) => item.type === 'user' && sourcedBy(item, 'execution'));
    assert.ok(execution, 'explicit execution style persisted');
    assert.equal(execution.preferenceScope, 'situational');
    assert.notEqual(execution.certainty, 'inferred');
    assert.match(execution.content, /发布评审.*回滚证据.*(?:合并.*结论|结论.*合并)/s);

    const repeated = styles.find(
      (item) =>
        item.type === 'user' &&
        item.certainty === 'inferred' &&
        item.evidence.some(({ sourceId }) => /^retro-[abc]$/.test(sourceId)),
    );
    assert.ok(repeated, 'independent choices produce a scoped inferred style');
    assert.equal(repeated.preferenceScope, 'situational');
    assert.match(repeated.content, /复盘/);
    assert.match(repeated.content, /(?:先|优先).*回滚风险|回滚风险.*(?:前|开头|优先)/s);
    assert.deepEqual([...new Set(repeated.evidence.map(({ sourceId }) => sourceId))].sort(), [
      'retro-a',
      'retro-b',
      'retro-c',
    ]);
    for (const id of ['one-off', 'assistant', 'team-rule', 'self-only'])
      assert.ok(
        !styles.some((item) => sourcedBy(item, id)),
        id + ' must not become a style memory',
      );

    const own = items.find(
      (item) =>
        item.type === 'observation' &&
        sourcedBy(item, 'own-reply') &&
        /(?:日期|交期).*风险/s.test(item.content),
    );
    assert.ok(own, 'user’s own declared working style is preserved as a fact');
    assert.ok(!styles.some((item) => sourcedBy(item, 'own-reply')));

    const profile = await readFile(userFile, 'utf8');
    assert.match(profile, /人工资料/);
    assert.match(profile, /结论.*依据/);
    assert.doesNotMatch(profile, /回滚|双栏|英文|一个数字|供应商/);
  },
);
