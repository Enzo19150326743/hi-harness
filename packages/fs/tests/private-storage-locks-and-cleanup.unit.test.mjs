import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  STORAGE_PROCESS_LOCK_FILENAME,
  acquireDirectoryMigrationLock,
  acquireStorageFileLock,
  acquireStorageProcessLock,
  cleanupAbandonedStagedCleanupTarget,
  computeStableFileKey,
  directoryMigrationLockPath,
  extractPrivatePathInode,
  getAvailableDiskSpaceBytes,
  getLocalFileSizeBytes,
  getLocalPathSizeBytes,
  identifyPrivatePath,
  inspectLocalSqliteFile,
  listActiveDirectoryMigrationLocks,
  privatePathsOverlap,
  storageFileLockPath,
  syncPrivateDirectoryTree,
  syncPrivateFile,
  verifyAndCleanupPrivateDirectory,
  verifyAndCleanupPrivateFile,
  verifyCleanupProofIdentity,
} from '../dist/index.js';

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hh-fs-storage-locks-'));
  await chmod(dir, 0o700);
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (error && error.code === 'ENOENT') return false;
    throw error;
  }
}

it('lets native plugins read their connection file without a SQLite runtime', () => {
  execFileSync(
    process.execPath,
    [
      '--no-experimental-sqlite',
      '--input-type=module',
      '--eval',
      `import { readTextFile } from './index.js';
       await readTextFile('../package.json');`,
    ],
    { cwd: new URL('../dist/', import.meta.url) },
  );
});

describe('Private cleanup path overlap, stable fileKey, and race-free storage process lock', () => {
  it('detects component-aware containment for ..archive children in both directions', async () => {
    await withTempDir(async (rootDir) => {
      const parentDir = path.join(rootDir, 'data-root');
      const dotDotArchiveChild = path.join(parentDir, '..archive');
      const siblingDir = path.join(rootDir, 'data-root-sibling');
      await mkdir(dotDotArchiveChild, { recursive: true, mode: 0o700 });
      await mkdir(siblingDir, { recursive: true, mode: 0o700 });
      await chmod(parentDir, 0o700);
      await chmod(dotDotArchiveChild, 0o700);
      await chmod(siblingDir, 0o700);
      await writeFile(path.join(dotDotArchiveChild, 'keep.txt'), 'important\n', { mode: 0o600 });

      // Component-aware overlap must treat ..archive as nested inside parentDir in BOTH directions.
      assert.equal(privatePathsOverlap(parentDir, dotDotArchiveChild), true);
      assert.equal(privatePathsOverlap(dotDotArchiveChild, parentDir), true);
      assert.equal(privatePathsOverlap(parentDir, siblingDir), false);
      assert.equal(privatePathsOverlap(siblingDir, parentDir), false);

      // Cleanup of ..archive child when parentDir is protected MUST be blocked.
      const childIdentity = await identifyPrivatePath(dotDotArchiveChild);
      assert.ok(childIdentity.cleanupFileKey);
      const childBlocked = await verifyAndCleanupPrivateDirectory({
        targetPath: dotDotArchiveChild,
        expectedFileKey: childIdentity.cleanupFileKey,
        activeProtectedPaths: [parentDir],
      });
      assert.equal(childBlocked.status, 'blocked');
      assert.equal(childBlocked.reason, 'protected_path_overlap');
      assert.equal(await pathExists(path.join(dotDotArchiveChild, 'keep.txt')), true);

      // Cleanup of parentDir when ..archive child is protected MUST also be blocked.
      const parentIdentity = await identifyPrivatePath(parentDir);
      assert.ok(parentIdentity.cleanupFileKey);
      const parentBlocked = await verifyAndCleanupPrivateDirectory({
        targetPath: parentDir,
        expectedFileKey: parentIdentity.cleanupFileKey,
        activeProtectedPaths: [dotDotArchiveChild],
      });
      assert.equal(parentBlocked.status, 'blocked');
      assert.equal(parentBlocked.reason, 'protected_path_overlap');
      assert.equal(await pathExists(path.join(dotDotArchiveChild, 'keep.txt')), true);
    });
  });

  it('verifies directory cleanup proofs by reboot-stable inode + capturedAt across legacy and unified key formats', async () => {
    assert.equal(computeStableFileKey({ dev: 0n, ino: 0n }), undefined);
    assert.equal(computeStableFileKey({ dev: 42n, ino: 99n }), '42:99');
    assert.equal(extractPrivatePathInode('ino:186820430'), '186820430');
    assert.equal(extractPrivatePathInode('16777234:186820430'), '186820430');
    assert.equal(extractPrivatePathInode('v2:16777234:186820430:1796303901424938781'), '186820430');
    assert.equal(extractPrivatePathInode('fallback:deadbeef'), undefined);
    assert.equal(extractPrivatePathInode('ino:0'), undefined);
    assert.equal(extractPrivatePathInode('16777234:0'), undefined);

    await withTempDir(async (rootDir) => {
      const targetDir = path.join(rootDir, 'target');
      await mkdir(targetDir, { mode: 0o700 });
      await chmod(targetDir, 0o700);
      await writeFile(path.join(targetDir, 'keep.txt'), 'safe\n', { mode: 0o600 });

      const identity = await identifyPrivatePath(targetDir);
      assert.ok(identity.inode);
      assert.equal(identity.cleanupFileKey, `ino:${identity.inode}`);
      const capturedAt = new Date(
        Math.max(Date.now(), Math.ceil(identity.birthtimeMs ?? 0)),
      ).toISOString();
      const predatingCapturedAt = new Date(
        Math.max(0, Math.floor((identity.birthtimeMs ?? Date.now()) - 60_000)),
      ).toISOString();
      const wrongInode = String(BigInt(identity.inode) + 1n);

      // Unified, legacy (different st_dev simulating APFS reboot drift), and v2 proofs all match same inode + capturedAt.
      for (const expectedFileKey of [
        identity.cleanupFileKey,
        `99999999:${identity.inode}`,
        `v2:99999999:${identity.inode}:12345`,
      ]) {
        assert.equal(
          verifyCleanupProofIdentity(identity, expectedFileKey, capturedAt),
          undefined,
          `expected ${expectedFileKey} to verify`,
        );
      }

      // Invalid keys, wrong inode, invalid capturedAt, or post-capture creation time (inode reuse) must be blocked.
      for (const [expectedFileKey, proofCapturedAt, reason] of [
        ['fallback:deadbeef', capturedAt, 'unstable_file_key'],
        ['ino:0', capturedAt, 'unstable_file_key'],
        [identity.cleanupFileKey, 'not-a-timestamp', 'unstable_file_key'],
        [`ino:${wrongInode}`, capturedAt, 'file_key_mismatch'],
        [`16777234:${wrongInode}`, capturedAt, 'file_key_mismatch'],
        ...(identity.birthtimeMs !== undefined
          ? [[identity.cleanupFileKey, predatingCapturedAt, 'file_key_mismatch']]
          : []),
      ]) {
        const outcome = await verifyAndCleanupPrivateDirectory({
          targetPath: targetDir,
          expectedFileKey,
          capturedAt: proofCapturedAt,
          activeProtectedPaths: [],
        });
        assert.deepEqual(outcome, { status: 'blocked', reason });
        assert.equal(await pathExists(path.join(targetDir, 'keep.txt')), true);
      }

      // Legacy <differentDev>:<inode> proof succeeds on cleanup after reboot st_dev drift.
      const cleaned = await verifyAndCleanupPrivateDirectory({
        targetPath: targetDir,
        expectedFileKey: `99999999:${identity.inode}`,
        capturedAt,
        activeProtectedPaths: [],
      });
      assert.deepEqual(cleaned, { status: 'cleaned' });
      assert.equal(await pathExists(targetDir), false);
    });
  });

  it('cleanupAbandonedStagedCleanupTarget removes only matching orphaned .cleanup-* siblings', async () => {
    await withTempDir(async (rootDir) => {
      const targetDir = path.join(rootDir, 'inst-retired');
      const orphanedStaged = path.join(rootDir, '.cleanup-inst-retired-abc');
      const unrelatedStaged = path.join(rootDir, '.cleanup-other-xyz');
      await mkdir(orphanedStaged, { mode: 0o700 });
      await chmod(orphanedStaged, 0o700);
      await writeFile(path.join(orphanedStaged, 'old.sqlite'), 'old-data\n', { mode: 0o600 });
      await mkdir(unrelatedStaged, { mode: 0o700 });
      await chmod(unrelatedStaged, 0o700);
      await writeFile(path.join(unrelatedStaged, 'other.sqlite'), 'other-data\n', { mode: 0o600 });

      const stagedIdentity = await identifyPrivatePath(orphanedStaged);
      assert.ok(stagedIdentity.inode);
      const capturedAt = new Date(
        Math.max(Date.now(), Math.ceil(stagedIdentity.birthtimeMs ?? 0)),
      ).toISOString();

      // Predating capturedAt leaves the staged directory untouched.
      if (stagedIdentity.birthtimeMs !== undefined) {
        const skipped = await cleanupAbandonedStagedCleanupTarget({
          targetPath: targetDir,
          expectedKind: 'directory',
          expectedFileKey: stagedIdentity.cleanupFileKey,
          capturedAt: new Date(stagedIdentity.birthtimeMs - 60_000).toISOString(),
        });
        assert.equal(skipped, false);
        assert.equal(await pathExists(orphanedStaged), true);
      }

      // Matching inode + capturedAt removes only the matching staged directory, leaving unrelated siblings intact.
      const removed = await cleanupAbandonedStagedCleanupTarget({
        targetPath: targetDir,
        expectedKind: 'directory',
        expectedFileKey: `99999999:${stagedIdentity.inode}`,
        capturedAt,
      });
      assert.equal(removed, true);
      assert.equal(await pathExists(orphanedStaged), false);
      assert.equal(await pathExists(path.join(unrelatedStaged, 'other.sqlite')), true);
    });
  });

  it('reclaims stale .storage.lock race-free so exactly one concurrent starter acquires and never unlinks winner', async () => {
    await withTempDir(async (rootDir) => {
      const dataRoot = path.join(rootDir, 'data');
      await mkdir(dataRoot, { recursive: true, mode: 0o700 });
      const lockPath = path.join(dataRoot, STORAGE_PROCESS_LOCK_FILENAME);

      // Seed a stale lock with a guaranteed-dead PID (and also a stale .reclaim file).
      await writeFile(
        lockPath,
        JSON.stringify({
          pid: 99999999,
          token: 'stale-token-1',
          acquiredAt: new Date(Date.now() - 60_000).toISOString(),
        }) + '\n',
        { mode: 0o600 },
      );
      await writeFile(
        `${lockPath}.reclaim`,
        JSON.stringify({
          pid: 99999998,
          token: 'stale-reclaim-token',
          acquiredAt: new Date(Date.now() - 60_000).toISOString(),
        }) + '\n',
        { mode: 0o600 },
      );

      // Launch 12 racing starters simultaneously.
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, () => acquireStorageProcessLock(dataRoot)),
      );

      const winners = results.filter((entry) => entry.status === 'fulfilled');
      const losers = results.filter((entry) => entry.status === 'rejected');

      assert.equal(winners.length, 1, 'exactly one concurrent starter must acquire the lock');
      assert.equal(losers.length, 11);
      for (const loser of losers) {
        assert.equal(loser.reason?.message, 'storage_in_use');
      }

      // Winner's lock file MUST still exist on disk with our live PID (no loser unlinked it).
      const lockStat = await lstat(lockPath, { bigint: true });
      assert.equal(lockStat.isFile(), true);
      const record = JSON.parse(await readFile(lockPath, 'utf8'));
      assert.equal(record.pid, process.pid);
      assert.notEqual(record.token, 'stale-token-1');

      // Releasing winner's lock removes .storage.lock cleanly and allows a subsequent acquisition.
      await winners[0].value();
      assert.equal(await pathExists(lockPath), false);

      const secondRelease = await acquireStorageProcessLock(dataRoot);
      assert.equal(await pathExists(lockPath), true);
      await secondRelease();
      assert.equal(await pathExists(lockPath), false);
    });
  });

  it('inspectLocalSqliteFile inspects without creating files and distinguishes missing, symlink, non-sqlite, and valid sqlite', async () => {
    await withTempDir(async (rootDir) => {
      // 1. Missing file inside non-existent parent -> never creates parent or file
      const missingDir = path.join(rootDir, 'never-created');
      const missingFile = path.join(missingDir, 'pa.sqlite');
      const missing = await inspectLocalSqliteFile(missingFile);
      assert.deepEqual(missing, {
        exists: false,
        isRegularFile: false,
        sizeBytes: 0,
        hasSqliteHeader: false,
      });
      assert.equal(await pathExists(missingDir), false);
      assert.equal(await pathExists(missingFile), false);

      // 2. Directory -> exists: true, isRegularFile: false
      const dirPath = path.join(rootDir, 'a-dir');
      await mkdir(dirPath, { mode: 0o700 });
      assert.deepEqual(await inspectLocalSqliteFile(dirPath), {
        exists: true,
        isRegularFile: false,
        sizeBytes: 0,
        hasSqliteHeader: false,
      });

      // 3. Empty file & non-sqlite regular file
      const emptyFile = path.join(rootDir, 'empty.sqlite');
      await writeFile(emptyFile, Buffer.alloc(0), { mode: 0o600 });
      assert.deepEqual(await inspectLocalSqliteFile(emptyFile), {
        exists: true,
        isRegularFile: true,
        sizeBytes: 0,
        hasSqliteHeader: false,
      });

      const junkFile = path.join(rootDir, 'junk.sqlite');
      await writeFile(junkFile, 'not a sqlite database at all!', { mode: 0o600 });
      assert.deepEqual(await inspectLocalSqliteFile(junkFile), {
        exists: true,
        isRegularFile: true,
        sizeBytes: Buffer.byteLength('not a sqlite database at all!'),
        hasSqliteHeader: false,
      });

      // 4. Genuine SQLite file -> hasSqliteHeader: true
      const realDbPath = path.join(rootDir, 'real.sqlite');
      const db = new DatabaseSync(realDbPath);
      try {
        db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);');
      } finally {
        db.close();
      }
      const realInspection = await inspectLocalSqliteFile(realDbPath);
      assert.equal(realInspection.exists, true);
      assert.equal(realInspection.isRegularFile, true);
      assert.ok(realInspection.sizeBytes >= 4096);
      assert.equal(realInspection.hasSqliteHeader, true);

      // 5. Symlink to a valid SQLite file -> isRegularFile: false, hasSqliteHeader: false
      const symlinkPath = path.join(rootDir, 'link.sqlite');
      await symlink(realDbPath, symlinkPath);
      assert.deepEqual(await inspectLocalSqliteFile(symlinkPath), {
        exists: true,
        isRegularFile: false,
        sizeBytes: 0,
        hasSqliteHeader: false,
      });
    });
  });

  it('acquireStorageFileLock and custom lockFileName enforce canonical file-scoped exclusion and race-free reclaim', async () => {
    await withTempDir(async (rootDir) => {
      const sharedDir = path.join(rootDir, 'shared-db');
      await mkdir(sharedDir, { recursive: true, mode: 0o700 });
      const dbFile = path.join(sharedDir, 'pa.sqlite');
      await writeFile(dbFile, 'SQLite format 3\0', { mode: 0o600 });

      // Symlink alias to the parent directory resolves to the same canonical file lock.
      const aliasDir = path.join(rootDir, 'alias-dir');
      await symlink(sharedDir, aliasDir);
      const aliasDbFile = path.join(aliasDir, 'pa.sqlite');

      // Different file in the same directory gets an independent lock.
      const otherDbFile = path.join(sharedDir, 'other.sqlite');
      await writeFile(otherDbFile, 'SQLite format 3\0', { mode: 0o600 });

      const releasePrimary = await acquireStorageFileLock(dbFile);
      try {
        // Contention via direct path AND via symlink alias MUST fail with storage_in_use.
        await assert.rejects(() => acquireStorageFileLock(dbFile), /storage_in_use/);
        await assert.rejects(() => acquireStorageFileLock(aliasDbFile), /storage_in_use/);

        // Independent file in same dir succeeds without interference.
        const releaseOther = await acquireStorageFileLock(otherDbFile);
        await releaseOther();
      } finally {
        await releasePrimary();
      }
      assert.equal(await pathExists(storageFileLockPath(dbFile)), false);

      // Stale file lock reclaim under concurrent starters -> exactly one winner.
      const lockPath = storageFileLockPath(dbFile);
      await writeFile(
        lockPath,
        JSON.stringify({
          pid: 99999999,
          token: 'dead-file-lock-token',
          acquiredAt: new Date(Date.now() - 60_000).toISOString(),
        }) + '\n',
        { mode: 0o600 },
      );
      const raceResults = await Promise.allSettled(
        Array.from({ length: 8 }, () => acquireStorageFileLock(dbFile)),
      );
      const winners = raceResults.filter((r) => r.status === 'fulfilled');
      const losers = raceResults.filter((r) => r.status === 'rejected');
      assert.equal(winners.length, 1);
      assert.equal(losers.length, 7);
      await winners[0].value();
      assert.equal(await pathExists(lockPath), false);

      // Custom lockFileName on acquireStorageProcessLock isolates from default .storage.lock.
      const customRelease = await acquireStorageProcessLock(sharedDir, {
        lockFileName: '.custom-v1.lock',
      });
      const defaultRelease = await acquireStorageProcessLock(sharedDir);
      await assert.rejects(
        () => acquireStorageProcessLock(sharedDir, { lockFileName: '.custom-v1.lock' }),
        /storage_in_use/,
      );
      await customRelease();
      await defaultRelease();
    });
  });

  it('reclaims 0-byte leftover and reused-PID JSON lock files automatically when kernel lock is unheld', async () => {
    await withTempDir(async (rootDir) => {
      const dataRoot = path.join(rootDir, 'data-zero-byte');
      await mkdir(dataRoot, { recursive: true, mode: 0o700 });
      const lockPath = path.join(dataRoot, STORAGE_PROCESS_LOCK_FILENAME);

      // 1. 0-byte leftover lock file (e.g. crash between open and write) MUST be reclaimed cleanly.
      await writeFile(lockPath, '', { mode: 0o600 });
      const releaseZero = await acquireStorageProcessLock(dataRoot);
      try {
        const record = JSON.parse(await readFile(lockPath, 'utf8'));
        assert.equal(record.pid, process.pid);
        assert.ok(typeof record.token === 'string' && record.token.length > 0);
      } finally {
        await releaseZero();
      }
      assert.equal(await pathExists(lockPath), false);

      // 2. Reused/live PID in JSON metadata (using OUR OWN live process.pid!) MUST be reclaimed
      // when no process actually holds the kernel lock.
      await writeFile(
        lockPath,
        JSON.stringify({
          pid: process.pid,
          token: 'reused-pid-token',
          acquiredAt: new Date(Date.now() - 60_000).toISOString(),
        }) + '\n',
        { mode: 0o600 },
      );
      const releaseReused = await acquireStorageProcessLock(dataRoot);
      try {
        const record = JSON.parse(await readFile(lockPath, 'utf8'));
        assert.equal(record.pid, process.pid);
        assert.notEqual(record.token, 'reused-pid-token');
      } finally {
        await releaseReused();
      }

      // 3. Same for acquireDirectoryMigrationLock: 0-byte & reused-PID JSON files reclaim cleanly.
      const targetDir = path.join(rootDir, 'v2-target');
      const migLockPath = directoryMigrationLockPath(targetDir);
      await writeFile(migLockPath, '', { mode: 0o600 });
      const releaseMig1 = await acquireDirectoryMigrationLock(targetDir, path.join(rootDir, '.s1'));
      await releaseMig1();

      await writeFile(
        migLockPath,
        JSON.stringify({
          pid: process.pid,
          targetDir,
          stagingDir: path.join(rootDir, '.s-old'),
          startedAt: new Date().toISOString(),
        }) + '\n',
        { mode: 0o600 },
      );
      // Since .sqlite kernel lock exists from previous acquire and is unheld, listActiveDirectoryMigrationLocks
      // sees it as stale even though JSON records a live PID!
      const activeBefore = await listActiveDirectoryMigrationLocks(rootDir);
      assert.equal(activeBefore.length, 0);

      const releaseMig2 = await acquireDirectoryMigrationLock(targetDir, path.join(rootDir, '.s2'));
      try {
        const activeDuring = await listActiveDirectoryMigrationLocks(rootDir);
        assert.equal(activeDuring.length, 1);
        assert.equal(activeDuring[0].pid, process.pid);
      } finally {
        await releaseMig2();
      }
    });
  });

  it('enforces cross-process kernel exclusion and releases immediately upon child SIGKILL', async () => {
    await withTempDir(async (rootDir) => {
      const dataRoot = path.join(rootDir, 'cross-proc');
      await mkdir(dataRoot, { recursive: true, mode: 0o700 });
      const distEntry = path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        '../dist/index.js',
      );

      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
            import { acquireStorageProcessLock } from ${JSON.stringify(distEntry)};
            await acquireStorageProcessLock(${JSON.stringify(dataRoot)});
            process.stdout.write('LOCK_READY\\n');
            setInterval(() => {}, 1000);
          `,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );

      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });

      try {
        await new Promise((resolvePromise, rejectPromise) => {
          child.stdout.on('data', (chunk) => {
            if (String(chunk).includes('LOCK_READY')) resolvePromise(undefined);
          });
          child.once('exit', (code) => {
            rejectPromise(new Error(`Child exited early (code=${code}): ${stderr}`));
          });
        });

        // While live child holds kernel lock, parent MUST get storage_in_use.
        await assert.rejects(() => acquireStorageProcessLock(dataRoot), /storage_in_use/);

        // SIGKILL child — OS kernel immediately releases the byte-range lock even though
        // the JSON metadata file is still left behind on disk!
        child.kill('SIGKILL');
        await new Promise((resolvePromise) => child.once('exit', resolvePromise));

        const lockPath = path.join(dataRoot, STORAGE_PROCESS_LOCK_FILENAME);
        assert.equal(await pathExists(lockPath), true, 'JSON file remains after SIGKILL');

        const releaseParent = await acquireStorageProcessLock(dataRoot);
        try {
          const record = JSON.parse(await readFile(lockPath, 'utf8'));
          assert.equal(record.pid, process.pid);
        } finally {
          await releaseParent();
        }
        assert.equal(await pathExists(lockPath), false);
      } finally {
        if (child.exitCode === null) {
          child.kill('SIGKILL');
        }
      }
    });
  });

  it('syncPrivateFile, syncPrivateDirectoryTree, getAvailableDiskSpaceBytes, and size helpers work cleanly', async () => {
    await withTempDir(async (rootDir) => {
      const treeDir = path.join(rootDir, 'tree');
      const nestedDir = path.join(treeDir, 'agents', 'pa-1');
      await mkdir(nestedDir, { recursive: true, mode: 0o700 });
      const fileA = path.join(treeDir, 'shared.sqlite');
      const fileB = path.join(nestedDir, 'pa-main.sqlite');
      const roFile = path.join(nestedDir, 'readonly.txt');
      await writeFile(fileA, Buffer.alloc(1024, 1), { mode: 0o600 });
      await writeFile(fileB, Buffer.alloc(2048, 2), { mode: 0o600 });
      await writeFile(roFile, 'readonly-data', { mode: 0o400 });
      await symlink(fileA, path.join(nestedDir, 'link-ignored'));

      try {
        await syncPrivateFile(fileA);
        await syncPrivateFile(roFile);
        await syncPrivateDirectoryTree(treeDir);

        assert.equal(await getLocalFileSizeBytes(fileA), 1024);
        assert.equal(await getLocalFileSizeBytes(path.join(rootDir, 'missing.bin')), 0);
        assert.equal(
          await getLocalPathSizeBytes(treeDir),
          1024 + 2048 + Buffer.byteLength('readonly-data'),
        );

        const freeExisting = await getAvailableDiskSpaceBytes(treeDir);
        assert.ok(freeExisting === null || (typeof freeExisting === 'number' && freeExisting > 0));

        // Non-existent nested path walks up to nearest existing ancestor.
        const freeMissing = await getAvailableDiskSpaceBytes(
          path.join(rootDir, 'does-not-exist-yet', 'sub', 'target'),
        );
        assert.ok(freeMissing === null || (typeof freeMissing === 'number' && freeMissing > 0));
      } finally {
        await chmod(roFile, 0o600).catch(() => undefined);
      }
    });
  });

  it('verifyAndCleanupPrivateFile deletes only verified file + direct SQLite sidecars while protecting siblings and blocking unsafe targets', async () => {
    await withTempDir(async (rootDir) => {
      const dbDir = path.join(rootDir, 'db');
      const v2Dir = path.join(dbDir, 'instances', 'sqlite-v2-default');
      await mkdir(v2Dir, { recursive: true, mode: 0o700 });
      await chmod(dbDir, 0o700);

      const layoutFile = path.join(dbDir, 'db.json');
      const v2SharedFile = path.join(v2Dir, 'shared.sqlite');
      const targetFile = path.join(dbDir, 'pa.sqlite');
      const walFile = `${targetFile}-wal`;
      const shmFile = `${targetFile}-shm`;
      const lockFile = storageFileLockPath(targetFile);
      const lockSqliteFile = `${lockFile}.sqlite`;
      const protectedSidecarTarget = path.join(dbDir, 'keep-me.txt');

      await writeFile(layoutFile, '{"primaryStorageId":"sqlite-v2-default"}\n', { mode: 0o600 });
      await writeFile(v2SharedFile, 'v2-primary-data\n', { mode: 0o600 });
      await writeFile(targetFile, 'SQLite format 3\0legacy-v1-data', { mode: 0o600 });
      await writeFile(walFile, 'wal-bytes', { mode: 0o600 });
      await writeFile(shmFile, 'shm-bytes', { mode: 0o600 });
      await writeFile(lockFile, '{"pid":1}\n', { mode: 0o600 });
      await writeFile(lockSqliteFile, 'lock-sqlite', { mode: 0o600 });
      await writeFile(protectedSidecarTarget, 'precious-sibling\n', { mode: 0o600 });

      const identity = await identifyPrivatePath(targetFile);
      assert.equal(identity.kind, 'file');
      assert.ok(identity.cleanupFileKey);

      // 1. Directory target is rejected as not_a_file.
      const dirIdentity = await identifyPrivatePath(v2Dir);
      const dirBlocked = await verifyAndCleanupPrivateFile({
        targetPath: v2Dir,
        expectedFileKey: dirIdentity.cleanupFileKey,
        activeProtectedPaths: [],
      });
      assert.equal(dirBlocked.status, 'blocked');
      assert.equal(dirBlocked.reason, 'not_a_file');
      assert.equal(await pathExists(v2SharedFile), true);

      // 2. Symlink target is rejected as symlink_rejected and real file untouched.
      const symlinkFile = path.join(dbDir, 'link-pa.sqlite');
      await symlink(targetFile, symlinkFile);
      const symlinkBlocked = await verifyAndCleanupPrivateFile({
        targetPath: symlinkFile,
        expectedFileKey: identity.cleanupFileKey,
        activeProtectedPaths: [v2Dir],
      });
      assert.equal(symlinkBlocked.status, 'blocked');
      assert.equal(symlinkBlocked.reason, 'symlink_rejected');
      assert.equal(await pathExists(targetFile), true);
      await rm(symlinkFile, { force: true });

      // 3. Invalid keys, mismatched inode, or capturedAt predating creation time leave the file and sidecars untouched.
      assert.ok(identity.inode);
      const capturedAt = new Date(
        Math.max(Date.now(), Math.ceil(identity.birthtimeMs ?? 0)),
      ).toISOString();
      const predatingCapturedAt = new Date(
        Math.max(0, Math.floor((identity.birthtimeMs ?? Date.now()) - 60_000)),
      ).toISOString();
      const wrongInode = String(BigInt(identity.inode) + 1n);
      for (const [expectedFileKey, proofCapturedAt, reason] of [
        ['fallback:deadbeef', capturedAt, 'unstable_file_key'],
        [identity.cleanupFileKey, 'invalid-date', 'unstable_file_key'],
        [`ino:${wrongInode}`, capturedAt, 'file_key_mismatch'],
        ...(identity.birthtimeMs !== undefined
          ? [[identity.cleanupFileKey, predatingCapturedAt, 'file_key_mismatch']]
          : []),
      ]) {
        const outcome = await verifyAndCleanupPrivateFile({
          targetPath: targetFile,
          expectedFileKey,
          capturedAt: proofCapturedAt,
          activeProtectedPaths: [v2Dir],
        });
        assert.deepEqual(outcome, { status: 'blocked', reason });
        assert.equal(await pathExists(targetFile), true);
        assert.equal(await pathExists(walFile), true);
      }

      // 4. Protected-path overlap (exact file or ancestor directory) is rejected.
      const exactOverlap = await verifyAndCleanupPrivateFile({
        targetPath: targetFile,
        expectedFileKey: identity.cleanupFileKey,
        activeProtectedPaths: [targetFile],
      });
      assert.equal(exactOverlap.status, 'blocked');
      assert.equal(exactOverlap.reason, 'protected_path_overlap');

      const ancestorOverlap = await verifyAndCleanupPrivateFile({
        targetPath: targetFile,
        expectedFileKey: identity.cleanupFileKey,
        activeProtectedPaths: [dbDir],
      });
      assert.equal(ancestorOverlap.status, 'blocked');
      assert.equal(ancestorOverlap.reason, 'protected_path_overlap');

      // 5. Broad permissions are rejected on POSIX.
      if (process.platform !== 'win32') {
        await chmod(targetFile, 0o644);
        const broadMode = await verifyAndCleanupPrivateFile({
          targetPath: targetFile,
          expectedFileKey: identity.cleanupFileKey,
          activeProtectedPaths: [v2Dir],
        });
        assert.equal(broadMode.status, 'blocked');
        assert.equal(broadMode.reason, 'permissions_too_broad');
        await chmod(targetFile, 0o600);
      }

      // 6. Symlinked sidecar MUST NOT delete its target!
      const symlinkSidecar = `${targetFile}-custom`;
      await symlink(protectedSidecarTarget, symlinkSidecar);

      // 7. Valid legacy <differentDev>:<inode> proof + capturedAt cleans ONLY targetFile + real SQLite sidecars!
      const cleaned = await verifyAndCleanupPrivateFile({
        targetPath: targetFile,
        expectedFileKey: `99999999:${identity.inode}`,
        capturedAt,
        activeProtectedPaths: [v2Dir],
        sidecarSuffixes: ['-wal', '-shm', '-custom'],
      });
      assert.equal(cleaned.status, 'cleaned');
      assert.equal(await pathExists(targetFile), false);
      assert.equal(await pathExists(walFile), false);
      assert.equal(await pathExists(shmFile), false);
      assert.equal(await pathExists(lockFile), false);
      assert.equal(await pathExists(lockSqliteFile), false);

      // Parent dir, db.json, v2 instances dir, and symlinked sidecar target MUST remain completely intact!
      assert.equal(await pathExists(dbDir), true);
      assert.equal(await pathExists(layoutFile), true);
      assert.equal(await pathExists(v2SharedFile), true);
      assert.equal(await pathExists(protectedSidecarTarget), true);
      await rm(symlinkSidecar, { force: true });

      // 8. Re-running on missing file returns status='missing'.
      const missing = await verifyAndCleanupPrivateFile({
        targetPath: targetFile,
        expectedFileKey: identity.cleanupFileKey,
        activeProtectedPaths: [v2Dir],
      });
      assert.equal(missing.status, 'missing');
    });
  });
});
