import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { resolveCanonicalPath } from './local.js';
import { renameAfterUnlock } from './rename.js';

export interface PrivatePathIdentity {
  readonly location: string;
  readonly fileKey: string | undefined;
  /** Reboot-stable decimal inode string (`stat.ino`), or `undefined` when unavailable. */
  readonly inode: string | undefined;
  /** Creation time in milliseconds (`stat.birthtimeNs / 1_000_000n`) when exposed by the filesystem. */
  readonly birthtimeMs: number | undefined;
  /** Reboot-stable inode identity (`ino:<inode>`) used for cleanup proofs across restarts. */
  readonly cleanupFileKey: string | undefined;
  readonly kind: 'directory' | 'file';
}

export interface VerifyAndCleanupPrivateDirectoryOptions {
  readonly targetPath: string;
  readonly expectedFileKey: string;
  /** ISO timestamp when the cleanup proof was captured; rejects paths created after `capturedAt`. */
  readonly capturedAt?: string;
  readonly activeProtectedPaths: readonly string[];
}

export interface VerifyAndCleanupPrivateFileOptions {
  readonly targetPath: string;
  readonly expectedFileKey: string;
  /** ISO timestamp when the cleanup proof was captured; rejects paths created after `capturedAt`. */
  readonly capturedAt?: string;
  readonly activeProtectedPaths: readonly string[];
  readonly sidecarSuffixes?: readonly string[];
}

export interface CleanupAbandonedStagedTargetOptions {
  readonly targetPath: string;
  readonly expectedKind: 'directory' | 'file';
  readonly expectedFileKey: string;
  readonly capturedAt?: string;
}

export interface PrivateDirectoryCleanupResult {
  readonly status: 'cleaned' | 'missing' | 'blocked';
  readonly reason?: string;
}

/**
 * Returns a rename-stable OS inode identity (`dev:ino`) for `stat`, or `undefined`
 * when the filesystem does not expose non-zero device/inode identifiers.
 */
export function computeStableFileKey(stat: BigIntStats): string | undefined {
  if (stat.dev !== 0n || stat.ino !== 0n) {
    return `${stat.dev.toString(10)}:${stat.ino.toString(10)}`;
  }
  return undefined;
}

const CAPTURED_AT_CLOCK_SKEW_MS = 5_000;
const POSITIVE_DECIMAL_RE = /^[1-9][0-9]*$/;

function computeInode(stat: BigIntStats): string | undefined {
  return stat.ino > 0n ? stat.ino.toString(10) : undefined;
}

function computeBirthtimeMs(stat: BigIntStats): number | undefined {
  return stat.birthtimeNs > 0n ? Number(stat.birthtimeNs / 1_000_000n) : undefined;
}

function computeCleanupFileKey(stat: BigIntStats): string | undefined {
  const inode = computeInode(stat);
  // Exclude st_dev because APFS/macOS dynamically reassigns BSD device IDs across reboots.
  return inode ? `ino:${inode}` : undefined;
}

/**
 * Extracts the non-zero decimal inode from any supported cleanup proof key format:
 * - unified reboot-stable format: `ino:<inode>`
 * - legacy pre-v2 format: `<dev>:<inode>`
 * - v2 format: `v2:<dev>:<inode>:<birthtimeNs>`
 */
export function extractPrivatePathInode(fileKey: string | undefined): string | undefined {
  if (typeof fileKey !== 'string' || fileKey.length === 0 || fileKey.startsWith('fallback:')) {
    return undefined;
  }
  const parts = fileKey.split(':');
  let rawInode: string | undefined;
  if (parts.length === 2 && parts[0] === 'ino') {
    rawInode = parts[1];
  } else if (parts.length === 2 && /^[0-9]+$/.test(parts[0]!)) {
    rawInode = parts[1];
  } else if (
    parts.length === 4 &&
    parts[0] === 'v2' &&
    /^[0-9]+$/.test(parts[1]!) &&
    /^[0-9]+$/.test(parts[3]!)
  ) {
    rawInode = parts[2];
  }
  if (!rawInode || !POSITIVE_DECIMAL_RE.test(rawInode)) {
    return undefined;
  }
  return rawInode;
}

/**
 * Verifies a path's identity against a persisted cleanup proof using two reboot-stable invariants:
 * 1. Inode match (`identity.inode === expectedInode`), ignoring reboot-volatile `st_dev`.
 * 2. When `capturedAt` is supplied and the filesystem exposes `birthtimeMs`, ensures the path
 *    existed at or before `capturedAt` (blocking post-capture inode reuse).
 */
export function verifyCleanupProofIdentity(
  identity: PrivatePathIdentity,
  expectedFileKey: string,
  capturedAt?: string,
): string | undefined {
  const expectedInode = extractPrivatePathInode(expectedFileKey);
  if (!expectedInode || !identity.inode) {
    return 'unstable_file_key';
  }
  if (identity.inode !== expectedInode) {
    return 'file_key_mismatch';
  }
  if (capturedAt !== undefined) {
    const capturedAtMs = Date.parse(capturedAt);
    if (!Number.isFinite(capturedAtMs)) {
      return 'unstable_file_key';
    }
    if (
      identity.birthtimeMs !== undefined &&
      identity.birthtimeMs > capturedAtMs + CAPTURED_AT_CLOCK_SKEW_MS
    ) {
      return 'file_key_mismatch';
    }
  }
  return undefined;
}

async function checkSameMountAsParent(
  targetStat: BigIntStats,
  parentDir: string,
): Promise<'cross_device_mount' | null> {
  if (targetStat.dev === 0n) return null;
  const parentStat = await lstat(parentDir, { bigint: true });
  if (parentStat.dev !== 0n && parentStat.dev !== targetStat.dev) {
    return 'cross_device_mount';
  }
  return null;
}

function checkPosixOwnershipAndMode(
  stat: BigIntStats,
): 'owner_mismatch' | 'permissions_too_broad' | null {
  if (process.platform === 'win32') return null;
  if (typeof process.getuid === 'function' && stat.uid !== BigInt(process.getuid())) {
    return 'owner_mismatch';
  }
  if ((Number(stat.mode) & 0o077) !== 0) {
    return 'permissions_too_broad';
  }
  return null;
}

function isSameOrNestedPath(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Component-aware bidirectional containment check: returns true when `left` and `right`
 * refer to the same path or either is nested inside the other (properly distinguishing
 * `..archive` from parent traversal `..`).
 */
export function privatePathsOverlap(left: string, right: string): boolean {
  const normalizedLeft = process.platform === 'win32' ? left.toLowerCase() : left;
  const normalizedRight = process.platform === 'win32' ? right.toLowerCase() : right;
  return (
    isSameOrNestedPath(normalizedLeft, normalizedRight) ||
    isSameOrNestedPath(normalizedRight, normalizedLeft)
  );
}

async function fsyncDirectoryIfSupported(dirPath: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(dirPath, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Resolves a stable, symlink-free identity (`location` + `fileKey`) for an existing
 * private regular file or directory owned by the current user with `0o077 === 0`.
 */
export async function identifyPrivatePath(targetPath: string): Promise<PrivatePathIdentity> {
  if (!isAbsolute(targetPath)) {
    throw new Error('Private path must be absolute');
  }
  const stat = await lstat(targetPath, { bigint: true });
  if (stat.isSymbolicLink()) {
    throw new Error('Private path must not be a symbolic link');
  }
  const kind: 'directory' | 'file' | null = stat.isDirectory()
    ? 'directory'
    : stat.isFile()
      ? 'file'
      : null;
  if (!kind) {
    throw new Error('Private path must be a regular file or directory');
  }
  const posixFailure = checkPosixOwnershipAndMode(stat);
  if (posixFailure === 'owner_mismatch') {
    throw new Error('Private path is not owned by the current user');
  }
  if (posixFailure === 'permissions_too_broad') {
    throw new Error('Private path permissions must not expose group or world access');
  }

  const canonicalPath = await realpath(targetPath);
  const canonicalStat = await lstat(canonicalPath, { bigint: true });
  if (canonicalStat.isSymbolicLink()) {
    throw new Error('Canonical private path must not be a symbolic link');
  }
  if (
    (kind === 'directory' && !canonicalStat.isDirectory()) ||
    (kind === 'file' && !canonicalStat.isFile())
  ) {
    throw new Error('Private path type changed during identification');
  }
  if (
    (stat.dev !== 0n || stat.ino !== 0n) &&
    (canonicalStat.dev !== stat.dev || canonicalStat.ino !== stat.ino)
  ) {
    throw new Error('Private path inode changed during identification');
  }

  const inode = computeInode(canonicalStat);
  const birthtimeMs =
    canonicalStat.birthtimeNs === stat.birthtimeNs ? computeBirthtimeMs(canonicalStat) : undefined;

  return {
    location: canonicalPath,
    fileKey: computeStableFileKey(canonicalStat),
    inode,
    birthtimeMs,
    cleanupFileKey: computeCleanupFileKey(canonicalStat),
    kind,
  };
}

/**
 * Verifies ownership, permissions, non-symlink status, non-overlap with active protected paths,
 * and `expectedFileKey` proof before atomically staging and recursively removing a retired
 * private directory. Never silently deletes mismatched or unsafe paths.
 */
export async function verifyAndCleanupPrivateDirectory(
  options: VerifyAndCleanupPrivateDirectoryOptions,
): Promise<PrivateDirectoryCleanupResult> {
  const { targetPath, expectedFileKey, capturedAt, activeProtectedPaths } = options;

  if (typeof expectedFileKey !== 'string' || expectedFileKey.length === 0) {
    return { status: 'blocked', reason: 'missing_file_key' };
  }
  if (!extractPrivatePathInode(expectedFileKey)) {
    return { status: 'blocked', reason: 'unstable_file_key' };
  }
  if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
    return { status: 'blocked', reason: 'path_not_absolute' };
  }

  let stat: BigIntStats;
  try {
    stat = await lstat(targetPath, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  if (stat.isSymbolicLink()) {
    return { status: 'blocked', reason: 'symlink_rejected' };
  }
  if (!stat.isDirectory()) {
    return { status: 'blocked', reason: 'not_a_directory' };
  }
  if (computeCleanupFileKey(stat) === undefined) {
    return { status: 'blocked', reason: 'unstable_file_key' };
  }

  const posixFailure = checkPosixOwnershipAndMode(stat);
  if (posixFailure) {
    return { status: 'blocked', reason: posixFailure };
  }

  let canonicalTarget: string;
  try {
    canonicalTarget = await realpath(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  const parentDir = dirname(canonicalTarget);
  if (parentDir === canonicalTarget) {
    return { status: 'blocked', reason: 'root_path_rejected' };
  }
  const dirMountFailure = await checkSameMountAsParent(stat, parentDir);
  if (dirMountFailure) {
    return { status: 'blocked', reason: dirMountFailure };
  }

  for (const protectedPath of activeProtectedPaths) {
    if (typeof protectedPath !== 'string' || !isAbsolute(protectedPath)) {
      return { status: 'blocked', reason: 'invalid_protected_path' };
    }
    const canonicalProtected = await resolveCanonicalPath(protectedPath);
    if (privatePathsOverlap(canonicalTarget, canonicalProtected)) {
      return { status: 'blocked', reason: 'protected_path_overlap' };
    }
  }

  let identity: PrivatePathIdentity;
  try {
    identity = await identifyPrivatePath(canonicalTarget);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    return {
      status: 'blocked',
      reason: error instanceof Error ? error.message : 'identification_failed',
    };
  }

  if (identity.kind !== 'directory') {
    return { status: 'blocked', reason: 'not_a_directory' };
  }
  const keyFailure = verifyCleanupProofIdentity(identity, expectedFileKey, capturedAt);
  if (keyFailure) {
    return { status: 'blocked', reason: keyFailure };
  }

  // Stage to a sibling directory before recursive removal to close TOCTOU swap windows.
  const stagedPath = join(parentDir, `.cleanup-${randomUUID()}`);
  try {
    await renameAfterUnlock(canonicalTarget, stagedPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  let stagedIdentity: PrivatePathIdentity;
  try {
    stagedIdentity = await identifyPrivatePath(stagedPath);
  } catch (error) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return {
      status: 'blocked',
      reason: error instanceof Error ? error.message : 'staged_identification_failed',
    };
  }

  if (stagedIdentity.kind !== 'directory') {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return { status: 'blocked', reason: 'not_a_directory' };
  }
  const stagedFailure = verifyCleanupProofIdentity(stagedIdentity, expectedFileKey, capturedAt);
  if (stagedFailure) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return {
      status: 'blocked',
      reason:
        stagedFailure === 'file_key_mismatch' ? 'file_key_changed_during_cleanup' : stagedFailure,
    };
  }

  await rm(stagedPath, { recursive: true, force: false });
  await fsyncDirectoryIfSupported(parentDir).catch(() => undefined);
  return { status: 'cleaned' };
}

const DEFAULT_SQLITE_FILE_SIDECAR_SUFFIXES = ['-wal', '-shm'] as const;

function isSafeSidecarSuffix(suffix: string): boolean {
  return (
    suffix.length > 0 &&
    !suffix.includes('/') &&
    !suffix.includes('\\') &&
    !suffix.includes('..') &&
    !suffix.includes('\0')
  );
}

/**
 * Verifies ownership, permissions, non-symlink regular-file status, non-overlap with active
 * protected paths, and `expectedFileKey` proof before atomically staging and removing a single
 * retired private file (plus best-effort direct SQLite sidecars in the same directory).
 * Never removes or modifies the parent directory or unrelated sibling files/directories.
 */
export async function verifyAndCleanupPrivateFile(
  options: VerifyAndCleanupPrivateFileOptions,
): Promise<PrivateDirectoryCleanupResult> {
  const { targetPath, expectedFileKey, capturedAt, activeProtectedPaths } = options;

  if (typeof expectedFileKey !== 'string' || expectedFileKey.length === 0) {
    return { status: 'blocked', reason: 'missing_file_key' };
  }
  if (!extractPrivatePathInode(expectedFileKey)) {
    return { status: 'blocked', reason: 'unstable_file_key' };
  }
  if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
    return { status: 'blocked', reason: 'path_not_absolute' };
  }

  let stat: BigIntStats;
  try {
    stat = await lstat(targetPath, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  if (stat.isSymbolicLink()) {
    return { status: 'blocked', reason: 'symlink_rejected' };
  }
  if (!stat.isFile()) {
    return { status: 'blocked', reason: 'not_a_file' };
  }
  if (computeCleanupFileKey(stat) === undefined) {
    return { status: 'blocked', reason: 'unstable_file_key' };
  }

  const posixFailure = checkPosixOwnershipAndMode(stat);
  if (posixFailure) {
    return { status: 'blocked', reason: posixFailure };
  }

  let canonicalTarget: string;
  try {
    canonicalTarget = await realpath(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  const parentDir = dirname(canonicalTarget);
  if (parentDir === canonicalTarget) {
    return { status: 'blocked', reason: 'root_path_rejected' };
  }
  const fileMountFailure = await checkSameMountAsParent(stat, parentDir);
  if (fileMountFailure) {
    return { status: 'blocked', reason: fileMountFailure };
  }

  const canonicalProtectedPaths: string[] = [];
  for (const protectedPath of activeProtectedPaths) {
    if (typeof protectedPath !== 'string' || !isAbsolute(protectedPath)) {
      return { status: 'blocked', reason: 'invalid_protected_path' };
    }
    const canonicalProtected = await resolveCanonicalPath(protectedPath);
    canonicalProtectedPaths.push(canonicalProtected);
    if (privatePathsOverlap(canonicalTarget, canonicalProtected)) {
      return { status: 'blocked', reason: 'protected_path_overlap' };
    }
  }

  let identity: PrivatePathIdentity;
  try {
    identity = await identifyPrivatePath(canonicalTarget);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    return {
      status: 'blocked',
      reason: error instanceof Error ? error.message : 'identification_failed',
    };
  }

  if (identity.kind !== 'file') {
    return { status: 'blocked', reason: 'not_a_file' };
  }
  const keyFailure = verifyCleanupProofIdentity(identity, expectedFileKey, capturedAt);
  if (keyFailure) {
    return { status: 'blocked', reason: keyFailure };
  }

  // Stage to a sibling file in the same parent directory before unlinking to close TOCTOU swap windows.
  const stagedPath = join(parentDir, `.cleanup-file-${randomUUID()}`);
  try {
    await renameAfterUnlock(canonicalTarget, stagedPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing' };
    }
    throw error;
  }

  let stagedIdentity: PrivatePathIdentity;
  try {
    stagedIdentity = await identifyPrivatePath(stagedPath);
  } catch (error) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return {
      status: 'blocked',
      reason: error instanceof Error ? error.message : 'staged_identification_failed',
    };
  }

  if (stagedIdentity.kind !== 'file') {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return { status: 'blocked', reason: 'not_a_file' };
  }
  const stagedFailure = verifyCleanupProofIdentity(stagedIdentity, expectedFileKey, capturedAt);
  if (stagedFailure) {
    await renameAfterUnlock(stagedPath, canonicalTarget).catch(() => undefined);
    return {
      status: 'blocked',
      reason:
        stagedFailure === 'file_key_mismatch' ? 'file_key_changed_during_cleanup' : stagedFailure,
    };
  }

  await rm(stagedPath, { force: false });

  // Best-effort removal of direct SQLite sidecars of this exact file in the same parent directory.
  const baseName = basename(canonicalTarget);
  const sidecarSuffixes = options.sidecarSuffixes ?? DEFAULT_SQLITE_FILE_SIDECAR_SUFFIXES;
  const candidateSidecars = new Set<string>();
  for (const suffix of sidecarSuffixes) {
    if (!isSafeSidecarSuffix(suffix)) continue;
    const candidate = `${canonicalTarget}${suffix}`;
    if (dirname(candidate) === parentDir) {
      candidateSidecars.add(candidate);
    }
  }
  for (const lockName of [
    `.${baseName}.storage.lock`,
    `.${baseName}.storage.lock.sqlite`,
    `.${baseName}.storage.lock.sqlite-wal`,
    `.${baseName}.storage.lock.sqlite-shm`,
    `..${baseName}.storage.lock`,
    `..${baseName}.storage.lock.sqlite`,
  ]) {
    candidateSidecars.add(join(parentDir, lockName));
  }

  for (const sidecarPath of candidateSidecars) {
    try {
      const sidecarStat = await lstat(sidecarPath, { bigint: true });
      if (sidecarStat.isSymbolicLink() || !sidecarStat.isFile()) continue;
      if (
        process.platform !== 'win32' &&
        typeof process.getuid === 'function' &&
        sidecarStat.uid !== BigInt(process.getuid())
      ) {
        continue;
      }
      const canonicalSidecar = await realpath(sidecarPath);
      if (dirname(canonicalSidecar) !== parentDir) continue;
      if (canonicalProtectedPaths.some((p) => privatePathsOverlap(canonicalSidecar, p))) {
        continue;
      }
      await rm(sidecarPath, { force: true });
    } catch {
      // Best-effort sidecar cleanup: ignore missing or inaccessible sidecars.
    }
  }

  await fsyncDirectoryIfSupported(parentDir).catch(() => undefined);
  return { status: 'cleaned' };
}

/**
 * Finishes removing an orphaned `.cleanup-*` / `.cleanup-file-*` sibling left behind if the
 * process crashed between atomic staging rename and recursive removal. Only deletes a staged
 * entry whose kind and `(inode, capturedAt)` proof match the persisted cleanup proof.
 */
export async function cleanupAbandonedStagedCleanupTarget(
  options: CleanupAbandonedStagedTargetOptions,
): Promise<boolean> {
  const { targetPath, expectedKind, expectedFileKey, capturedAt } = options;
  if (!isAbsolute(targetPath) || !extractPrivatePathInode(expectedFileKey)) {
    return false;
  }
  const canonicalTarget = await resolveCanonicalPath(targetPath);
  const parentDir = dirname(canonicalTarget);
  if (parentDir === canonicalTarget) return false;

  const prefix = expectedKind === 'file' ? '.cleanup-file-' : '.cleanup-';
  let entries: string[];
  try {
    entries = await readdir(parentDir);
  } catch {
    return false;
  }

  let removedAny = false;
  for (const name of entries) {
    if (!name.startsWith(prefix)) continue;
    if (expectedKind === 'directory' && name.startsWith('.cleanup-file-')) continue;
    const candidatePath = join(parentDir, name);
    let matched = false;
    try {
      const stat = await lstat(candidatePath, { bigint: true });
      if (stat.isSymbolicLink()) continue;
      if (expectedKind === 'directory' ? !stat.isDirectory() : !stat.isFile()) continue;
      if ((await checkSameMountAsParent(stat, parentDir)) !== null) continue;
      const identity = await identifyPrivatePath(candidatePath);
      if (identity.kind !== expectedKind) continue;
      if (verifyCleanupProofIdentity(identity, expectedFileKey, capturedAt) !== undefined) {
        continue;
      }
      matched = true;
    } catch {
      // Leave mismatched or inaccessible entries untouched.
      continue;
    }
    if (matched) {
      await rm(candidatePath, { recursive: expectedKind === 'directory', force: false });
      removedAny = true;
    }
  }
  if (removedAny) {
    await fsyncDirectoryIfSupported(parentDir).catch(() => undefined);
  }
  return removedAny;
}
