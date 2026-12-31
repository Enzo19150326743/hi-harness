import { constants } from 'node:fs';
import { join, relative, isAbsolute, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstat, open, unlink, rename, link, type FileHandle } from 'node:fs/promises';

// Windows lacks O_NOFOLLOW. Bind the regular directory entry to the opened file ID.
export async function openRegular(path: string): Promise<FileHandle> {
  if (process.platform !== 'win32')
    return open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  const entry = await lstat(path, { bigint: true });
  if (!entry.isFile()) throw new Error('file_not_regular');
  const file = await open(path, 'r');
  try {
    const actual = await file.stat({ bigint: true });
    if (entry.dev !== actual.dev || entry.ino !== actual.ino) throw new Error('file_changed');
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

// Only remove a bounded regular file if the inspected directory entry still matches.
export async function removeMatchingLocalFile(
  root: string,
  path: string,
  limit: number,
  matches: (text: string) => boolean,
) {
  const parts = relative(root, path).split(sep);
  if (isAbsolute(relative(root, path)) || parts.includes('..') || !parts.at(-1))
    throw new Error('invalid_local_path');
  try {
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      dir = join(dir, part);
      if (!(await lstat(dir)).isDirectory()) return;
    }
    const stat = await lstat(path, { bigint: true });
    if (!stat.isFile() || stat.size > limit) return;
    const file = await openRegular(path);
    try {
      const opened = await file.stat({ bigint: true });
      if (opened.ino !== stat.ino || opened.dev !== stat.dev || !opened.isFile()) return;
      const buffer = Buffer.alloc(limit + 1);
      const { bytesRead } = await file.read(buffer);
      if (BigInt(bytesRead) !== stat.size || !matches(buffer.toString('utf8', 0, bytesRead)))
        return;
    } finally {
      await file.close();
    }
    const current = await lstat(path, { bigint: true });
    if (current.ino !== stat.ino || current.dev !== stat.dev || current.ctimeNs !== stat.ctimeNs)
      return;
    // Claim the entry before deleting it. A concurrent writer may replace the
    // original name at any point. Never unlink that name or overwrite a newer file.
    const claimed = path + '.' + randomUUID();
    await rename(path, claimed);
    const moved = await lstat(claimed, { bigint: true });
    if (
      moved.ino !== stat.ino ||
      moved.dev !== stat.dev ||
      moved.mtimeNs !== stat.mtimeNs ||
      moved.size !== stat.size
    ) {
      await link(claimed, path);
    }
    await unlink(claimed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
