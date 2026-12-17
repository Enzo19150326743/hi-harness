import { appendFileSync, readFileSync } from 'node:fs';

const [command, standalone, method, path] = process.argv.slice(2);
if (command === 'acp') {
  process.argv[2] = 'OpenCode';
  process.argv[3] = 'prompts.jsonl';
  await import('../../../harness-adapter/tests/fixtures/acp-agent.mjs');
  process.exit(0);
}
if (command !== 'api' || standalone !== '--standalone' || method !== 'GET') process.exit(1);
const { pathname, searchParams } = new URL(path, 'http://localhost');
const { info, messages, trailingEmptyPage } = JSON.parse(readFileSync('session.json', 'utf8'));
if (pathname === '/api/session/' + info.id) {
  process.stdout.write(JSON.stringify({ data: info }));
} else if (pathname === '/api/session/' + info.id + '/message') {
  const [order, start] = (searchParams.get('cursor') ?? searchParams.get('order') + ':0').split(
    ':',
  );
  const rows = order === 'desc' ? messages.reverse() : messages;
  const from = Number(start);
  const end = from + Number(searchParams.get('limit'));
  const data = rows.slice(from, end).map((row) => {
    if (!row.toolBytes) return row;
    return {
      ...row,
      content: [
        {
          type: 'tool',
          state: {
            status: 'completed',
            content: [{ type: 'text', text: 'x'.repeat(row.toolBytes) }],
          },
        },
      ],
    };
  });
  const output = JSON.stringify({
    data,
    cursor: {
      next: end < rows.length || (trailingEmptyPage && data.length) ? order + ':' + end : null,
    },
  });
  appendFileSync(
    'pages.jsonl',
    JSON.stringify({ ids: data.map((item) => item.id), bytes: Buffer.byteLength(output) }) + '\n',
  );
  process.stdout.write(output);
} else process.exit(1);
