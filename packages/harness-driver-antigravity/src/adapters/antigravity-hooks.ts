import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownerExited } from './antigravity-settings.js';

// agy runs commands through sh or cmd.exe. Keep the command independent of user paths,
// and never forward the raw hook input (which can include prompts and tool arguments).
const report = `
  try {
    const { rootConversationId: root, conversationId: child, hookEventName: event } =
      JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    if (typeof root === 'string' && typeof child === 'string' && root !== child) {
      const pipe = require('node:net').connect(process.env.HH_AGY_ACTIVITY_PIPE);
      pipe.on('error', () => pipe.destroy());
      pipe.setTimeout(500, () => pipe.destroy());
      pipe.end(JSON.stringify({ root, child, event }));
    }
  } catch {}
`
  .replace(/\s+/g, ' ')
  .trim();

function pluginFiles(name: string) {
  // Only the clients leasing this plugin set its unique variable. Other Runtime
  // processes and native CLI invocations in the same directory skip the command.
  const node = 'HH_AGY_NODE_' + name.split('-').at(-1);
  const command =
    process.platform === 'win32'
      ? `if defined ${node} "%${node}%" -e "${report}"`
      : `if [ -n "$${node}" ]; then "$${node}" -e "${report}"; fi`;
  const hooks = [{ type: 'command', command, timeout: 2 }];
  return {
    node,
    files: {
      'hooks.json': JSON.stringify({ [name]: { PreInvocation: hooks, Stop: hooks } }),
      'plugin.json': JSON.stringify({
        name,
        version: '1.0.0',
        description: 'hi harness subagent activity',
      }),
    },
  };
}

function warn() {
  process.emitWarning('Could not manage temporary Antigravity activity hooks.', {
    code: 'HH_AGY_HOOKS',
  });
}

async function ensureDirectory(path: string) {
  try {
    await mkdir(path, { mode: 0o700 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !(await lstat(path)).isDirectory())
      throw error;
    return false;
  }
}

async function removePlugin(plugins: string, name: string, created = false) {
  const directory = join(plugins, name);
  try {
    // Never follow a replaced plugin directory, overwrite edits, or recursively
    // remove files in the workspace. The same ownership check applies after a crash.
    for (const path of [join(plugins, '../..'), join(plugins, '..'), plugins, directory])
      if (!(await lstat(path)).isDirectory()) return;
    let owned = created;
    for (const [file, expected] of Object.entries(pluginFiles(name).files)) {
      const path = join(directory, file);
      const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (
        stat?.isFile() &&
        stat.size === Buffer.byteLength(expected) &&
        (await readFile(path, 'utf8')) === expected
      ) {
        await unlink(path);
        owned = true;
      }
    }
    if (owned) await rmdir(directory);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) warn();
  }
}

async function install(
  cwd: string,
  retryMissingParent = true,
): Promise<{ node: string; close(): Promise<void> }> {
  const agents = join(cwd, '.agents');
  const plugins = join(agents, 'plugins');
  const name = `hh-agy-activity-${process.pid}-${randomBytes(8).toString('hex')}`;
  const { node, files } = pluginFiles(name);
  let createdAgents = false;
  let createdPlugins = false;
  let createdPlugin = false;
  async function close() {
    if (createdPlugin) await removePlugin(plugins, name, true);
    for (const path of [createdPlugins && plugins, createdAgents && agents]) {
      if (!path) continue;
      try {
        if ((await lstat(cwd)).isDirectory() && (await lstat(agents)).isDirectory())
          await rmdir(path);
      } catch (cause) {
        const error = cause as NodeJS.ErrnoException;
        if (error.code !== 'ENOTEMPTY' && error.code !== 'ENOENT') warn();
      }
    }
  }
  try {
    if (!(await lstat(cwd)).isDirectory()) throw new Error('Invalid managed workspace');
    createdAgents = await ensureDirectory(agents);
    createdPlugins = await ensureDirectory(plugins);
    for (const entry of await readdir(plugins, { withFileTypes: true })) {
      const match = /^hh-agy-activity-([1-9]\d{0,8})-[a-f0-9]{16}$/.exec(entry.name);
      if (entry.isDirectory() && match && ownerExited(Number(match[1])))
        await removePlugin(plugins, entry.name);
    }
    const directory = join(plugins, name);
    await mkdir(directory, { mode: 0o700 });
    createdPlugin = true;
    for (const [file, contents] of Object.entries(files))
      await writeFile(join(directory, file), contents, { flag: 'wx', mode: 0o600 });
    return { node, close };
  } catch (error) {
    await close();
    // A different Runtime can remove an empty parent between ensureDirectory and
    // mkdir. Retry setup once, including the directory and symlink checks.
    if (!createdPlugin && retryMissingParent && (error as NodeJS.ErrnoException).code === 'ENOENT')
      return install(cwd, false);
    throw error;
  }
}

interface WorkspacePlugin {
  users: number;
  ready: ReturnType<typeof install>;
  closing?: Promise<void>;
}

const workspaces = new Map<string, WorkspacePlugin>();

async function acquire(cwd: string) {
  const key = await realpath(cwd);
  let shared = workspaces.get(key);
  // The previous owner may still remove .agents/plugins. Recheck after waiting
  // so concurrent openers share whichever installation started first.
  while (shared?.closing) {
    await shared.closing;
    shared = workspaces.get(key);
  }
  if (!shared) {
    shared = { users: 0, ready: install(cwd) };
    workspaces.set(key, shared);
  }
  shared.users++;
  try {
    const plugin = await shared.ready;
    return {
      node: plugin.node,
      async release() {
        if (--shared.users) return;
        shared.closing = plugin.close();
        try {
          await shared.closing;
        } finally {
          workspaces.delete(key);
        }
      },
    };
  } catch (error) {
    if (!--shared.users) workspaces.delete(key);
    throw error;
  }
}

function receive(socket: Socket, activity: (root: string) => void) {
  socket.on('error', () => socket.destroy());
  socket.setTimeout(1000, () => socket.destroy());
  let body = '';
  socket.on('data', (chunk: Buffer) => {
    body += chunk.toString();
    if (body.length > 512) socket.destroy();
  });
  socket.on('end', () => {
    if (body.length > 512) return;
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return;
    }
    if (
      typeof data?.root === 'string' &&
      data.root &&
      typeof data.child === 'string' &&
      data.child.trim() &&
      data.child !== data.root &&
      (data.event === 'PreInvocation' || data.event === 'Stop')
    )
      activity(data.root);
  });
}

export async function observeSubagents(cwd: string, onConnect: () => (root: string) => void) {
  let directory: string | undefined;
  const sockets = new Set<Socket>();
  // Only recent activity matters to the idle timer. Bound pending frames, but
  // make room for a fresh signal when older helpers have stalled mid-write.
  const maxPending = 16;
  const server = createServer((socket) => {
    if (sockets.size >= maxPending) {
      const oldest = sockets.values().next().value!;
      sockets.delete(oldest);
      oldest.destroy();
    }
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    receive(socket, onConnect());
  });
  let plugin: Awaited<ReturnType<typeof acquire>> | undefined;
  async function close() {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>((done) => server.close(() => done()));
    if (directory) await rmdir(directory).catch(warn);
    await plugin?.release();
  }
  try {
    // A private directory prevents other local accounts from opening the socket.
    if (process.platform !== 'win32') directory = await mkdtemp(join(tmpdir(), 'hh-agy-'));
    const pipe = directory
      ? join(directory, 'events')
      : '\\\\.\\pipe\\' + 'hh-' + randomBytes(16).toString('hex');
    // Avoid silently truncated Unix socket paths on platforms with short sun_path.
    if (directory && Buffer.byteLength(pipe) >= 104)
      throw new Error('Antigravity activity socket path too long');
    server.listen(pipe);
    await once(server, 'listening');
    server.on('error', warn);
    plugin = await acquire(cwd);
    return { env: { [plugin.node]: process.execPath, HH_AGY_ACTIVITY_PIPE: pipe }, close };
  } catch {
    await close();
    warn();
    return undefined;
  }
}
