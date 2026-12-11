import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, rm, rmdir, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createGunzip } from 'node:zlib';
import { readLocalFileChunks } from './private-stream.js';

const exec = promisify(execFile);

// Keep transfers separate from the publisher's staging area and rollback backup.
export async function withInstallDownloadDirectory<T>(
  root: string,
  work: (scratch: string) => Promise<T>,
) {
  if (!isAbsolute(root)) throw new Error('Download directory must be absolute');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(root, `.download-${process.pid}-`));
  try {
    return await work(scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function ownerExited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

// Old installers did not record an owner and curl wrote the archive directly. A partial
// archive alone is ambiguous: a stalled curl can hold it open indefinitely while suspended.
async function legacyWriterGone(archive: string) {
  if (process.platform === 'win32') {
    try {
      await exec(
        join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference = 'Stop'; [IO.File]::Open($env:HH_ARCHIVE, 'Open', 'Read', 'None').Dispose()",
        ],
        { env: { ...process.env, HH_ARCHIVE: archive }, windowsHide: true, timeout: 5000 },
      );
      return true;
    } catch {
      return false;
    }
  }
  try {
    await exec(
      process.platform === 'darwin' ? '/usr/sbin/lsof' : '/usr/bin/lsof',
      ['-nP', '-t', '--', archive],
      { timeout: 5000 },
    );
    return false;
  } catch (error) {
    const result = error as { code?: number; stdout?: string; stderr?: string };
    return result.code === 1 && result.stdout === '' && result.stderr === '';
  }
}

async function interruptedLegacyArchive(path: string) {
  const info = await lstat(path);
  if (!info.isFile()) return false;
  if (!(await legacyWriterGone(path))) return false;
  try {
    await pipeline(
      Readable.from(readLocalFileChunks(path)),
      createGunzip(),
      new Writable({
        write(_chunk, _encoding, done) {
          done();
        },
      }),
    );
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'Z_BUF_ERROR';
  }
}

/** Reclaim interrupted transfers in one installer-owned root, preserving staged rollback data. */
export async function cleanupInterruptedArchiveInstalls(root: string, archiveName: string) {
  if (!isAbsolute(root) || !/^[\w-]+\.tar\.gz$/.test(archiveName))
    throw new Error('Invalid archive installation path');
  try {
    if (!(await lstat(root)).isDirectory()) return;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const match = /^\.download-(?:([1-9]\d{0,9})-)?[A-Za-z0-9]{6}$/.exec(entry.name);
      if (!entry.isDirectory() || !match) continue;
      const pid = Number(match[1]);
      if (match[1] && (pid > 2147483647 || !ownerExited(pid))) continue;
      const stage = join(root, entry.name);
      try {
        const archive = join(stage, archiveName);
        const children = await readdir(stage, { withFileTypes: true });
        const hasArchive = children.some((child) => child.name === archiveName && child.isFile());
        if (match[1]) {
          // Owned download directories contain only the archive. Publication uses separate staging.
          if (children.length !== Number(hasArchive)) continue;
        } else {
          if (
            !hasArchive ||
            children.length !== 2 ||
            !children.some((child) => child.name === 'payload' && child.isDirectory())
          )
            continue;
          const payload = join(stage, 'payload');
          if ((await readdir(payload)).length || !(await interruptedLegacyArchive(archive)))
            continue;
        }
        if (hasArchive) await unlink(archive);
        if (!match[1]) await rmdir(join(stage, 'payload'));
        await rmdir(stage);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
