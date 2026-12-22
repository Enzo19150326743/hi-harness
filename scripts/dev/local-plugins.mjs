import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pnpmCommand } from './workspaces.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { createReadStream, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function splitDirectories(value) {
  if (!value) return [];
  return value
    .split(process.platform === 'win32' ? /[,;]/ : /[:,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

// Preserve path boundaries between the dev coordinator, watcher and Runtime.
// Only the original user-supplied environment variable has delimiter syntax.
export function localPluginChildEnv(directories) {
  return {
    HH_DEV_LOCAL_PLUGINS: undefined,
    HH_DEV_TRIAL_SOURCES: directories.length ? JSON.stringify(directories) : undefined,
  };
}

/** Parse dev-only --local-plugin flags and HH_DEV_LOCAL_PLUGINS env without affecting desktop args. */
export function parseLocalPluginArgs(argv = [], env = process.env) {
  const directories = env.HH_DEV_TRIAL_SOURCES
    ? JSON.parse(env.HH_DEV_TRIAL_SOURCES)
    : splitDirectories(env.HH_DEV_LOCAL_PLUGINS);
  if (!Array.isArray(directories) || !directories.every((path) => typeof path === 'string' && path))
    throw new Error('Invalid local plugin paths');
  const remainingArgs = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--local-plugin') {
      const next = argv[++i];
      if (!next || next.startsWith('--'))
        throw new Error('Usage: --local-plugin <directory-or-.tgz>');
      directories.push(next);
    } else if (arg.startsWith('--local-plugin=')) {
      const value = arg.slice('--local-plugin='.length).trim();
      if (!value) throw new Error('Usage: --local-plugin=<directory-or-.tgz>');
      directories.push(value);
    } else {
      remainingArgs.push(arg);
    }
  }
  const unique = [...new Set(directories.map((dir) => resolve(dir)))];
  return { directories: unique, remainingArgs };
}

async function packageMetadata(dir) {
  const { readPackageAsset } = await import('@hi-harness/fs');
  return JSON.parse(new TextDecoder().decode(await readPackageAsset(dir, 'package.json')));
}

// A reuse probe runs in the desktop coordinator. Only the Runtime may import the plugin.
async function inspectLocalPluginSource(pluginDir, verifyReuse = false) {
  const { readPackageAsset } = await import('@hi-harness/fs');
  const { checkPluginRuntimeApi } = await import('@hi-harness/plugin-sdk');
  const { pluginModules, staticManifest } = await import('@hi-harness/plugin-sdk/validate');
  const pkg = await packageMetadata(pluginDir);
  const descriptor = pkg.hhPlugin;
  if (!descriptor || typeof descriptor !== 'object')
    throw new Error(`Local plugin ${pluginDir} is missing package.json "hhPlugin" metadata`);
  checkPluginRuntimeApi(descriptor.runtimeApi);
  const entry = (descriptor.entry ?? 'extension.mjs').replace(/^\.\//, '');
  const entryPath = resolve(pluginDir, entry);
  const exportName = descriptor.export ?? 'default';
  const files = [];
  for (const file of descriptor.ui?.files ?? []) {
    const path = typeof file === 'string' ? file : file.path;
    const data = await readPackageAsset(pluginDir, 'ui/' + path);
    files.push({ path, sha256: createHash('sha256').update(data).digest('hex') });
  }
  // Two checkouts can share a manifest and version. Keep filesystem paths out of PluginView.
  const hash = createHash('sha256').update(JSON.stringify([await realpath(pluginDir), pkg, files]));
  let manifest;
  let hasComputedImports = false;
  const modules = pluginModules([entry], (path) => readPackageAsset(pluginDir, path));
  for await (const { filename: path, data: bytes, parsed } of modules) {
    hash.update(JSON.stringify([path, createHash('sha256').update(bytes).digest('hex')]));
    if (!parsed) continue;
    if (verifyReuse && path === entry)
      manifest = staticManifest(parsed.program, exportName, descriptor.kind);
    hasComputedImports ||= parsed.computed;
  }
  if (verifyReuse) {
    if (hasComputedImports || !manifest?.id)
      throw new Error(
        'Cannot verify dynamic plugin sources. Stop the running Runtime and restart with --local-plugin.',
      );
    checkVersion(pkg, manifest);
  }
  return {
    pluginDir,
    pkg,
    descriptor,
    entryPath,
    exportName,
    files,
    manifest,
    sourceFingerprint: hash.digest('hex'),
  };
}

function checkVersion(pkg, manifest) {
  // Existing development-only directories may omit a package version.
  if (pkg.version !== undefined && pkg.version !== manifest.version)
    throw new Error('Plugin manifest version does not match package.json');
}

async function loadLocalPluginDescriptor(pluginDir) {
  const source = await inspectLocalPluginSource(pluginDir);
  const { entryPath, exportName } = source;
  const loaded = await import(pathToFileURL(entryPath).href);
  const definition = loaded[exportName];
  if (!definition?.manifest?.id)
    throw new Error(`Local plugin ${entryPath} does not export "${exportName}" with a manifest`);
  checkVersion(source.pkg, definition.manifest);
  return { ...source, definition };
}

export async function resolveLocalPluginTrials(directories) {
  if (directories.some(isPluginArchive))
    throw new Error('Stop the running Runtime and start it with --local-plugin to test this .tgz.');
  return Promise.all(
    directories.map(async (dir) => {
      const { manifest, sourceFingerprint } = await inspectLocalPluginSource(dir, true);
      return { id: manifest.id, sourceFingerprint };
    }),
  );
}

export const isPluginArchive = (source) => /\.tgz$/i.test(source);

function catalogEntry({ pluginDir, descriptor, entryPath, exportName, definition, files }) {
  let ui;
  let assets;
  if (descriptor.ui) {
    ui = { ...descriptor.ui, files };
    assets = relative(dirname(entryPath), join(pluginDir, 'ui')).replaceAll('\\', '/') || '.';
    if (!assets.startsWith('.')) assets = './' + assets;
  }
  const storageCollections = (descriptor.permissions ?? [])
    .filter((permission) => permission.startsWith('storage:intercept:'))
    .map((permission) => permission.slice('storage:intercept:'.length));
  return {
    manifest: { ...definition.manifest, ...(ui && { ui }) },
    ...(assets && { assets }),
    module: entryPath,
    export: exportName,
    grants: definition.manifest.capabilities ?? [],
    ...(storageCollections.length && { storageCollections }),
  };
}

// Local plugin entries may point at compiled dist/*.js. Watch those outputs as well.
export async function watchLocalPlugins(sources, changed) {
  const { watchSources, watchFiles } = await import('./watch.mjs');
  const closeDirs = watchSources(
    sources.filter((source) => !isPluginArchive(source)),
    changed,
    () => true,
    true,
  );
  const closeFiles = watchFiles(sources.filter(isPluginArchive), changed);
  return () => {
    closeDirs();
    closeFiles();
  };
}

async function trialRegistration(tempDir, source, local) {
  const { prepareExtension } = await import('@hi-harness/plugin-sdk');
  const { pluginPackageSpec } = await import('@hi-harness/contracts');
  const directory = randomUUID();
  const prefix = join(tempDir, directory);
  await mkdir(prefix);
  let name = local?.pkg.name;
  let sourceFingerprint = local?.sourceFingerprint;
  if (!local) {
    if (!(await stat(source)).isFile()) throw new Error('Expected a local .tgz file');
    const hash = createHash('sha256').update(JSON.stringify(await realpath(source)));
    for await (const chunk of createReadStream(source)) hash.update(chunk);
    sourceFingerprint = hash.digest('hex');
    await writeFile(join(prefix, 'package.json'), JSON.stringify({ private: true }));
    const [command, args] = pnpmCommand([
      'add',
      '--ignore-workspace',
      '--ignore-scripts',
      '--save-exact',
      '--',
      source,
    ]);
    await promisify(execFile)(command, args, { cwd: prefix, windowsHide: true, timeout: 120_000 });
    const project = JSON.parse(await readFile(join(prefix, 'package.json'), 'utf8'));
    const names = Object.keys(project.dependencies ?? {});
    if (names.length !== 1) throw new Error('Expected one local archive package');
    [name] = names;
  }
  if (typeof name !== 'string' || pluginPackageSpec(name)?.name !== name)
    throw new Error('Invalid local plugin package name');
  const installed = join(prefix, 'node_modules', name);
  if (local) {
    await mkdir(dirname(installed), { recursive: true });
    await symlink(source, installed, 'junction');
  }
  const { hhPlugin } = local?.pkg ?? (await packageMetadata(installed));
  const allowed =
    hhPlugin?.permissions ?? (hhPlugin?.kind === 'channel' ? ['channel:register'] : []);
  const { registration } = await prepareExtension(tempDir, directory, name, undefined, allowed);
  return { ...registration, developmentTrial: { sourceFingerprint } };
}

/** Source directories use the development catalog. Archives use the npm package loader. */
export async function createDevPluginCatalog(baseCatalogPath, sources) {
  const baseDir = dirname(resolve(baseCatalogPath));
  const catalog = JSON.parse(await readFile(baseCatalogPath, 'utf8'));
  for (const entry of catalog.plugins) {
    if (entry.module) {
      if (entry.module.startsWith('.') || isAbsolute(entry.module))
        entry.module = resolve(baseDir, entry.module);
    } else if (typeof entry.assets === 'string') {
      entry.assets = resolve(baseDir, entry.assets);
    }
  }
  const tempDir = await mkdtemp(join(tmpdir(), 'hh-dev-plugins-'));
  const cleanup = () => rmSync(tempDir, { recursive: true, force: true });
  try {
    const plugins = [];
    const catalogTrials = new Map();
    const seen = new Set(catalog.plugins.map((entry) => entry.manifest.id));
    for (const input of sources) {
      const source = resolve(input);
      const local = isPluginArchive(source) ? undefined : await loadLocalPluginDescriptor(source);
      let manifest;
      if (
        local &&
        !(local.descriptor.kind === 'channel' && typeof local.definition.configure !== 'function')
      ) {
        const entry = catalogEntry(local);
        manifest = entry.manifest;
        catalogTrials.set(manifest.id, { sourceFingerprint: local.sourceFingerprint });
        catalog.plugins.push(entry);
      } else {
        const registration = await trialRegistration(tempDir, source, local);
        manifest = registration.definition.manifest;
        plugins.push(registration);
      }
      if (seen.has(manifest.id))
        throw new Error(`Duplicate plugin id "${manifest.id}" from ${source}`);
      seen.add(manifest.id);
    }
    const catalogPath = join(tempDir, 'plugin-catalog.json');
    await writeFile(catalogPath, JSON.stringify(catalog, null, 2), { flag: 'wx', mode: 0o600 });
    return { catalogPath, plugins, catalogTrials, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
