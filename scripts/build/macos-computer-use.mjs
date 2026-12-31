import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from '../dev/workspaces.mjs';

export const computerUseSources = [
  'apps/desktop/native/ComputerUseDriver.swift',
  'apps/desktop/native/ComputerUseCursor.swift',
  'apps/desktop/native/ComputerUseIndicator.swift',
  'apps/desktop/native/ComputerUseWorker.swift',
  'apps/desktop/native/ComputerUseExecutor.swift',
  'apps/desktop/native/ComputerUseConnection.swift',
];
export const computerUseHeader = 'apps/desktop/native/ComputerUseDriver.h';
export const computerUseNotices = 'apps/desktop/native/ComputerUseNotices.txt';
const library = 'libcua_driver_sdk.dylib';
// The official archive includes the SDK and matching cursor worker.
const version = '0.86.0';
const archives = {
  arm64: '412c00fce748136335e64c15fc71fa333bf4233a9cdbfce57e8ffbc4270057ce',
  x86_64: 'ea814e7061e0a697c8237f019deb74bc1d91af8a7c83facc32a9e1c9183e8c96',
  universal: 'f9dbfea98afb8c8dc15f2e3e4bb89b0eedcc1a55219f74e93090c773b8d85c3f',
};

async function driverArchive(arch) {
  if (!Object.hasOwn(archives, arch))
    throw new Error('Unsupported Cua Driver architecture: ' + arch);
  const name = `cua-driver-rs-${version}-darwin-${arch}-binary.tar.gz`;
  const cache = join(root, '.runtime/cua-driver');
  const archive = join(cache, name);
  const verified = async (file) => {
    const bytes = await readFile(file);
    if (createHash('sha256').update(bytes).digest('hex') === archives[arch]) return bytes;
  };
  if (existsSync(archive)) {
    const cached = await verified(archive);
    if (cached) return cached;
  }
  await mkdir(cache, { recursive: true });
  const temporary = await mkdtemp(join(cache, 'download-'));
  try {
    const file = join(temporary, name);
    execFileSync('/usr/bin/curl', [
      '--disable',
      '-fsSL',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      '--retry',
      '2',
      '--max-time',
      '120',
      '--output',
      file,
      `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${version}/${name}`,
    ]);
    const bytes = await verified(file);
    if (!bytes) throw new Error('Cua Driver archive checksum mismatch for ' + arch);
    await rename(file, archive);
    return bytes;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function installComputerUseDriver(contents, architectures, stage, identity) {
  const directory = join(contents, 'Frameworks');
  const output = join(directory, library);
  const helpers = join(contents, 'Helpers');
  const worker = join(helpers, 'cua-driver');
  const notices = join(contents, 'Resources/ComputerUseNotices.txt');
  await rm(output, { force: true });
  await rm(worker, { force: true });
  await rm(notices, { force: true });
  // Hardened Runtime library validation requires the SDK and host to share a team.
  if (identity === '-') return;
  const slices = architectures.map((arch) => (arch === 'x64' ? 'x86_64' : arch));
  const arch = slices.length > 1 ? 'universal' : slices[0];
  const archive = await driverArchive(arch);
  execFileSync('/usr/bin/tar', ['-xzf', '-', '-C', stage, 'cua-driver', library], {
    input: archive,
  });
  await mkdir(directory, { recursive: true });
  await mkdir(helpers, { recursive: true });
  await mkdir(join(contents, 'Resources'), { recursive: true });
  await copyFile(join(root, computerUseNotices), notices);
  await copyFile(join(stage, library), output);
  await copyFile(join(stage, 'cua-driver'), worker);
  for (const file of [output, worker]) {
    execFileSync('/usr/bin/lipo', [file, '-verify_arch', ...slices]);
    if (identity)
      execFileSync('/usr/bin/codesign', [
        '--force',
        '--options',
        'runtime',
        '--sign',
        identity,
        file,
      ]);
  }
}
