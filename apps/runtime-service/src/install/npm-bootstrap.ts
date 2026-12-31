import { createPrivateFile } from '@hi-harness/fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { systemTool } from './codex.js';
import { installEnvironment } from './environment.js';

const exec = promisify(execFile);
type Progress = (receivedBytes: number) => void;

/** Share only the pinned archive across requests. Each install gets a private executable tree. */
export function createNpmBootstrap(
  sha512: string,
  download: (scratch: string, report: Progress) => Promise<Buffer>,
) {
  let archive: Promise<Buffer> | undefined;
  const listeners = new Set<Progress>();
  let received: number | undefined;
  function report(bytes: number) {
    received = bytes;
    for (const listener of listeners) listener(bytes);
  }
  async function verifiedArchive(scratch: string) {
    received = 0;
    const bytes = await download(scratch, report).catch(async (error) => {
      // curl --retry covers transient HTTP errors but misses TLS and connection resets.
      if (![35, 52, 55, 56].includes(error.code)) throw error;
      await delay(250);
      return download(scratch, report);
    });
    if (createHash('sha512').update(bytes).digest('base64') !== sha512)
      throw new Error('harness_install_integrity');
    return bytes;
  }
  return async (scratch: string, onProgress?: Progress) => {
    archive ??= verifiedArchive(scratch)
      .finally(() => {
        listeners.clear();
        received = undefined;
      })
      .catch((error) => {
        archive = undefined;
        throw error;
      });
    if (onProgress && received !== undefined) {
      onProgress(received);
      listeners.add(onProgress);
    }
    const bytes = await archive;
    const filename = join(scratch, 'npm.tgz');
    const file = await createPrivateFile(filename);
    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
    await exec(await systemTool('tar'), ['-xf', filename, '-C', scratch], {
      env: installEnvironment(scratch),
      windowsHide: true,
    });
    return join(scratch, 'package/bin/npm-cli.js');
  };
}
