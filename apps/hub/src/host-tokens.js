import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { prepareLocalDatabaseFile } from '@hi-harness/fs';

const digest = (token) => createHash('sha256').update(token).digest('hex');

class TokenError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readInput(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new TokenError(413, 'body_too_large');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString());
    if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new TokenError(400, 'invalid_json');
}

function fields(input, current = { note: '', maxHosts: 1, expiresAt: null, disabled: 0 }) {
  const allowed = ['note', 'maxHosts', 'expiresAt', 'disabled'];
  if (Object.keys(input).some((name) => !allowed.includes(name)))
    throw new TokenError(400, 'invalid_field');
  const {
    note = current.note,
    maxHosts = current.maxHosts,
    expiresAt = current.expiresAt,
    disabled = Boolean(current.disabled),
  } = input;
  if (typeof note !== 'string' || note.length > 100 || typeof disabled !== 'boolean')
    throw new TokenError(400, 'invalid_field');
  if (!Number.isSafeInteger(maxHosts) || maxHosts < 1 || maxHosts > 1000)
    throw new TokenError(400, 'invalid_limit');
  if (
    expiresAt !== null &&
    expiresAt !== current.expiresAt &&
    (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > 8640000000000000)
  )
    throw new TokenError(400, 'invalid_expiry');
  return [note.trim(), maxHosts, expiresAt, Number(disabled)];
}

function active(token) {
  return (
    token &&
    !token.revokedAt &&
    !token.disabled &&
    (token.expiresAt === null || token.expiresAt > Date.now())
  );
}

export async function openHostTokens(dataDir, hosts, onChange) {
  const file = dataDir
    ? await prepareLocalDatabaseFile(join(dataDir, 'host-tokens.sqlite'))
    : ':memory:';
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS tokens (
      id TEXT PRIMARY KEY, hash TEXT UNIQUE, note TEXT NOT NULL, maxHosts INTEGER NOT NULL,
      expiresAt INTEGER, disabled INTEGER NOT NULL, createdAt INTEGER NOT NULL, revokedAt INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS bindings (
      tokenId TEXT NOT NULL REFERENCES tokens(id), hostId TEXT NOT NULL,
      boundAt INTEGER NOT NULL, lastConnectedAt INTEGER NOT NULL, releasedAt INTEGER,
      PRIMARY KEY(tokenId, hostId)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS bound_host ON bindings(hostId) WHERE releasedAt IS NULL;
  `);
  const byHash = db.prepare('SELECT * FROM tokens WHERE hash = ?');
  const binding = db.prepare('SELECT releasedAt FROM bindings WHERE tokenId = ? AND hostId = ?');
  const usage = db.prepare(
    'SELECT count(*) AS used FROM bindings WHERE tokenId = ? AND releasedAt IS NULL',
  );
  const owner = db.prepare('SELECT tokenId FROM bindings WHERE hostId = ? AND releasedAt IS NULL');
  const connect = db.prepare(`INSERT INTO bindings(tokenId, hostId, boundAt, lastConnectedAt)
    VALUES (?, ?, ?, ?) ON CONFLICT(tokenId, hostId) DO UPDATE SET lastConnectedAt = excluded.lastConnectedAt`);

  // One synchronous admission step per validated upgrade. Reconnects never consume a new slot.
  function admit(secret, hostId) {
    const token = byHash.get(digest(secret));
    if (!active(token)) return null;
    const { id, expiresAt } = token;
    const live = hosts.get(hostId);
    if (live && live.tokenId !== id) return null;
    const previous = binding.get(id, hostId);
    if (previous?.releasedAt) return null;
    if (!previous && (owner.get(hostId) || usage.get(id).used >= token.maxHosts)) return null;
    const now = Date.now();
    connect.run(id, hostId, now, now);
    return { id, expiresAt };
  }

  function list() {
    const tokens = db
      .prepare(
        `SELECT id, note, maxHosts, expiresAt, disabled, createdAt, revokedAt
      FROM tokens ORDER BY createdAt DESC`,
      )
      .all();
    const byId = new Map();
    for (const token of tokens) {
      token.disabled = Boolean(token.disabled);
      token.expired = token.expiresAt !== null && token.expiresAt <= Date.now();
      token.hosts = [];
      byId.set(token.id, token);
    }
    for (const row of db.prepare('SELECT * FROM bindings ORDER BY lastConnectedAt DESC').all()) {
      const { tokenId, ...host } = row;
      host.online = hosts.get(host.hostId)?.tokenId === tokenId;
      byId.get(tokenId).hosts.push(host);
    }
    return { persistent: Boolean(dataDir), tokens };
  }

  function change(id, action, input) {
    const current = db.prepare('SELECT * FROM tokens WHERE id = ?').get(id);
    if (!current) throw new TokenError(404, 'unknown_token');
    if (current.revokedAt) throw new TokenError(409, 'revoked');
    if (action === 'unbind') {
      const { hostId } = input;
      if (typeof hostId !== 'string' || !/^[a-f0-9]{16,64}$/i.test(hostId))
        throw new TokenError(400, 'invalid_host_id');
      // Remember the released pair so the old Runtime's retry loop cannot reclaim the slot.
      const result = db
        .prepare(
          'UPDATE bindings SET releasedAt = ? WHERE tokenId = ? AND hostId = ? AND releasedAt IS NULL',
        )
        .run(Date.now(), id, hostId);
      if (!result.changes) throw new TokenError(404, 'not_bound');
      onChange(id, hostId, false, null);
    } else if (action === 'revoke') {
      const now = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE tokens SET revokedAt = ?, hash = NULL WHERE id = ?').run(now, id);
        db.prepare(
          'UPDATE bindings SET releasedAt = ? WHERE tokenId = ? AND releasedAt IS NULL',
        ).run(now, id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      onChange(id, null, false, null);
    } else {
      const values = fields(input, current);
      const [, maxHosts, expiresAt, disabled] = values;
      if (usage.get(id).used > maxHosts) throw new TokenError(409, 'hosts_over_limit');
      db.prepare(
        'UPDATE tokens SET note = ?, maxHosts = ?, expiresAt = ?, disabled = ? WHERE id = ?',
      ).run(...values, id);
      onChange(id, null, active({ disabled, expiresAt }), expiresAt);
    }
    return { ok: true };
  }

  async function handle(req, res, path) {
    const reply = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    try {
      if (path === '/api/host-tokens') {
        if (req.method === 'GET') return reply(200, list());
        if (req.method === 'POST') {
          const values = fields(await readInput(req));
          const id = randomUUID();
          const token = 'hh_' + id.slice(0, 8) + '_' + randomBytes(32).toString('base64url');
          db.prepare(
            `INSERT INTO tokens(id,hash,note,maxHosts,expiresAt,disabled,createdAt)
            VALUES(?,?,?,?,?,?,?)`,
          ).run(id, digest(token), ...values, Date.now());
          return reply(201, { id, token });
        }
      }
      const route = /^\/api\/host-tokens\/([0-9a-f-]{36})(?:\/(unbind|revoke))?$/.exec(path);
      if (!route || req.method !== (route[2] ? 'POST' : 'PATCH'))
        return reply(404, { error: 'not_found' });
      return reply(200, change(route[1], route[2], await readInput(req)));
    } catch (error) {
      if (!(error instanceof TokenError)) throw error;
      return reply(error.status, { error: error.message });
    }
  }

  return { admit, handle, close: () => db.close() };
}
