import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { desktopAnalytics } from './desktop-analytics.mjs';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { distributionRoot, desktopConfigRoot } from '../dev/distribution.mjs';
import { root, pnpmCommand } from '../dev/workspaces.mjs';
import { writeDependencyNotices } from './compact-runtime.mjs';

const source = join(root, 'apps/desktop/native-windows');
export function buildBridge(name, resources) {
  return build({
    entryPoints: [join(source, name + '.mjs')],
    outfile: join(resources, name + '.mjs'),
    platform: 'node',
    target: 'node22',
    format: 'esm',
    bundle: true,
    banner: {
      js: "import {createRequire} from 'node:module'; const require = createRequire(import.meta.url);",
    },
    define: { 'process.env.WS_NO_BUFFER_UTIL': '"1"', 'process.env.WS_NO_UTF_8_VALIDATE': '"1"' },
  });
}
export async function buildWindowsDesktop(destination, web) {
  if (process.arch !== 'x64') throw new Error('Build the Windows Desktop on Windows x64.');
  const edition = join(distributionRoot, 'windows/WindowsEdition.cs');
  const analytics = desktopAnalytics(
    JSON.parse(await readFile(join(distributionRoot, 'package.json'), 'utf8')),
  );
  execFileSync(
    'dotnet',
    [
      'publish',
      join(source, 'HH.Desktop.Windows'),
      ...(existsSync(edition) ? ['-p:HHWindowsEditionFile=' + edition] : []),
      ...(analytics?.endpoint ? ['-p:HHDesktopAnalyticsEndpoint=' + analytics.endpoint] : []),
      '-c',
      'Release',
      '-r',
      'win-x64',
      '--self-contained',
      'true',
      '-o',
      destination,
    ],
    { stdio: 'inherit' },
  );
  const resources = join(destination, 'Resources');
  await mkdir(join(resources, 'bin'), { recursive: true });
  await cp(process.execPath, join(resources, 'bin/node.exe'));
  await cp(join(dirname(process.execPath), 'LICENSE'), join(resources, 'Node-LICENSE.txt'));
  await cp(join(source, 'pet-sheet.mjs'), join(resources, 'pet-sheet.mjs'));
  await cp(
    join(root, 'apps/desktop/dev/windows-worker-gate.mjs'),
    join(resources, 'worker-gate.mjs'),
  );
  await cp(join(desktopConfigRoot, 'desktop-release.json'), join(resources, 'release-config.json'));
  await cp(web, join(resources, 'web'), { recursive: true });
  await buildBridge('client-entry', resources);
  // The native Pet renderer uses sharp. It does not need a Memory model or Runtime.
  const tools = join(resources, 'pet-tools');
  await mkdir(tools);
  await writeFile(
    join(tools, 'package.json'),
    JSON.stringify({ private: true, dependencies: { sharp: '0.34.5' } }),
  );
  const [exe, args] = pnpmCommand([
    '--dir',
    tools,
    '--config.node-linker=hoisted',
    '--config.package-import-method=copy',
    'install',
    '--prod',
    '--ignore-workspace',
    '--no-frozen-lockfile',
    '--ignore-scripts',
  ]);
  execFileSync(exe, args, { stdio: 'inherit', cwd: tools });
  for (const name of [
    'pnpm-lock.yaml',
    'node_modules/.modules.yaml',
    'node_modules/.pnpm/lock.yaml',
    'node_modules/.pnpm-workspace-state-v1.json',
  ])
    await rm(join(tools, name), { force: true });
  await writeFile(join(destination, '.hh-desktop-product'), '1\n');
}

export async function compactWindowsPetTools(resources) {
  const tools = join(resources, 'pet-tools');
  const modules = join(tools, 'node_modules');
  const require = createRequire(join(tools, 'package.json'));
  const entry = require.resolve('sharp');
  const { outputFiles } = await build({
    entryPoints: [entry],
    outfile: entry,
    allowOverwrite: true,
    write: false,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['@img/*'],
  });
  await writeDependencyNotices(modules, join(tools, 'THIRD-PARTY-NOTICES.txt'));
  const manifest = await readFile(require.resolve('sharp/package.json'));
  for (const name of await readdir(modules)) {
    // Sharp loads the platform .node and its colocated libvips DLLs through @img.
    if (name !== '@img') await rm(join(modules, name), { recursive: true });
  }
  await mkdir(dirname(entry), { recursive: true });
  await writeFile(join(modules, 'sharp/package.json'), manifest);
  await writeFile(entry, outputFiles[0].contents);
}
