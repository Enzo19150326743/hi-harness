import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeMemory } from '../dist/index.js';

test('full profile edits keep the explicit language, compare the raw snapshot and budget the final file', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'hh-profile-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const path = join(workspace, 'USER.md');
  const marker = '<!-- hh:communication-language --> Preferred communication language: French\n';
  const initial = marker + '<!-- hh-memory:start -->\n- old\n<!-- hh-memory:end -->';
  await writeFile(path, initial);
  const save = (body, base) => writeMemory({ workspace }, 'user', body, base);
  await save(initial.replace('old', 'new'), initial);
  const updated = await readFile(path, 'utf8');
  assert.equal(updated, marker + '\n- new\n');
  await assert.rejects(save('stale', initial), { code: 'conflict' });
  await assert.rejects(save('x'.repeat(8001), updated), /memory_too_large/);
  await assert.rejects(save('x'.repeat(8000), updated), /size limit/);
  assert.equal(await readFile(path, 'utf8'), updated);
  await save('', updated);
  assert.equal(await readFile(path, 'utf8'), marker);
});

test('orphan, nested and duplicate delimiters cannot take ownership of user text', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'hh-profile-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const path = join(workspace, 'USER.md');
  const start = '<!-- hh-memory:start -->',
    end = '<!-- hh-memory:end -->';
  const block = start + 'Original' + end;
  for (const input of [start + 'custom', end + start, block + block, start + block + end]) {
    await writeFile(path, block);
    await writeMemory({ workspace }, 'user', input, block);
    assert.equal(await readFile(path, 'utf8'), input.replaceAll(start, '').replaceAll(end, ''));
  }
});
