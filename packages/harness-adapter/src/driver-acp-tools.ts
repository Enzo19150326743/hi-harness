import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createMcpHandler, Server } from '@modelcontextprotocol/server';
import type { DriverPort, Json, Snapshot } from './api.js';
import { toolFailureText } from './extension.js';

type Invoke = Parameters<DriverPort['run']>[2];

/** One loopback endpoint per native session. Only a pending turn can execute its tools. */
export async function serveAcpTools(tools: Snapshot['tools']) {
  const secret = Buffer.from('Bearer ' + randomBytes(32).toString('base64url'));
  let active: { invoke: Invoke } | undefined;
  const server = createServer(async (req, res) => {
    const supplied = Buffer.from(req.headers.authorization ?? '');
    if (supplied.length !== secret.length || !timingSafeEqual(supplied, secret)) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST' || req.url !== '/mcp') {
      res.writeHead(405).end();
      return;
    }
    // Freeze the receiving turn before reading the body or awaiting middleware.
    const turn = active;
    const disconnected = new AbortController();
    res.once('close', () => disconnected.abort());
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1048576) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const handler = createMcpHandler(() => {
        const mcp = new Server({ name: 'hh', version: '1' }, { capabilities: { tools: {} } });
        mcp.setRequestHandler('tools/list', async () => ({
          tools: tools.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema: { ...inputSchema, type: 'object' as const },
          })),
        }));
        mcp.setRequestHandler('tools/call', async ({ params }, ctx) => {
          try {
            const check = () => {
              if (active !== turn || disconnected.signal.aborted)
                throw new Error('ACP turn is no longer active');
              ctx.mcpReq.signal.throwIfAborted();
            };
            if (!turn) throw new Error('No active ACP turn');
            check();
            if (!tools.some((tool) => tool.name === params.name)) throw new Error('Unknown tool');
            const result = await turn.invoke(
              params.name,
              (params.arguments ?? {}) as Json,
              JSON.stringify(ctx.mcpReq.id),
              check,
            );
            return { content: [{ type: 'text', text: JSON.stringify(result) }] };
          } catch (error) {
            return { isError: true, content: [{ type: 'text', text: toolFailureText(error) }] };
          }
        });
        return mcp;
      });
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers))
        if (typeof value === 'string') headers.set(key, value);
      const response = await handler.fetch(
        new Request('http://127.0.0.1/mcp', {
          method: 'POST',
          headers,
          body: Buffer.concat(chunks).toString(),
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing ACP tool endpoint');
  const close = () => {
    active = undefined;
    server.close();
    server.closeAllConnections();
  };
  return {
    descriptor: {
      type: 'http' as const,
      name: 'hh',
      url: 'http://127.0.0.1:' + address.port + '/mcp',
      headers: [{ name: 'Authorization', value: secret.toString() }],
    },
    setTurn(invoke?: Invoke) {
      active = invoke ? { invoke } : undefined;
    },
    close,
  };
}
