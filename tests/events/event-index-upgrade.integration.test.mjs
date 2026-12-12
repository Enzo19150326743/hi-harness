import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { testDirectory } from '../support/test-directory.mjs';
import { applySqliteV1Migrations } from '../../plugins/storage/sqlite/dist/index.js';

test('opening a current schema supplies its missing conversation and event indexes', async (t) => {
  const dataRoot = await testDirectory('hh-indexes-');
  const dbPath = join(dataRoot, 'pa.sqlite');
  const initial = new DatabaseSync(dbPath);
  const first = applySqliteV1Migrations(initial);
  assert.equal(first.schemaVersion, 38);
  initial.exec('DROP INDEX records_chat_message_seq; DROP INDEX records_inbox_event');
  initial.close();

  const reopened = new DatabaseSync(dbPath);
  t.after(() => reopened.close());
  applySqliteV1Migrations(reopened);
  const indexes = reopened
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='index' AND name IN ('records_chat_message_seq','records_inbox_event') ORDER BY name",
    )
    .all();
  assert.deepEqual(
    indexes.map((row) => row.name),
    ['records_chat_message_seq', 'records_inbox_event'],
  );
});
