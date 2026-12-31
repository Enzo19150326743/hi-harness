import { isBuiltin } from 'node:module';
import { matchesGlob, posix, resolve } from 'node:path';
import { readNpmArchive, readPackageAsset } from '@hi-harness/fs';
import { checkAuthorDependencies, dependencyName } from './author-boundary.js';
import { checkPermissions, inspectPluginPackage, inspectServerManifest } from './loader.js';
import { pluginRuntimeApiVersion } from './runtime-compatibility.js';
import { parseModule, staticManifest } from './static-entry.js';

export { parseModule, staticManifest };

export async function createPluginProject(name: string) {
  const { createPluginProject } = await import('./create.js');
  return createPluginProject(name);
}

function checkFiles(files: unknown, path: string) {
  if (files === undefined) return;
  if (!Array.isArray(files) || files.some((pattern) => typeof pattern !== 'string'))
    throw new Error('Expected package.json files to be an array of patterns');
  const parts = path.split('/');
  let included = false;
  for (const pattern of files) {
    const glob = pattern.replace(/^!?(?:\.\/)?/, '').replace(/\/$/, '');
    if (parts.some((_, i) => matchesGlob(parts.slice(0, i + 1).join('/'), glob)))
      included = !pattern.startsWith('!');
  }
  if (!included) throw new Error('package.json files excludes ' + path);
}

type ReadSource = (path: string) => Promise<Uint8Array | undefined>;

// Use the supplied, bounded package reader for every candidate. A symlink, oversized file
// or inaccessible asset must never be treated as an absent file.
async function readModule(load: ReadSource, path: string, commonjs: boolean) {
  if (commonjs && !posix.extname(path)) {
    for (const filename of [path, path + '.js', path + '.json']) {
      try {
        const data = await load(filename);
        if (data) return { filename, data };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  } else {
    const data = await load(path);
    if (data) return { filename: path, data };
  }
  throw new Error('Missing npm archive file: ' + path);
}

/** Dev fingerprints and validation must walk the same relative dependency graph without importing it. */
export async function* pluginModules(
  entries: readonly string[],
  load: ReadSource,
  policy?: { dependencies: ReadonlyMap<string, string>; uiFiles: ReadonlySet<string> },
) {
  const pending = new Map<string, { path: string; commonjs: boolean }>();
  const seen = new Set<string>();
  let size = 0;
  function enqueue(path: string, commonjs = false) {
    pending.set(commonjs ? 'require:' + path : path, { path, commonjs });
    if (pending.size > 4096) throw new Error('Plugin exceeds validation limits');
  }
  for (const path of entries) enqueue(path);
  for (const { path, commonjs } of pending.values()) {
    if (seen.has(path)) continue;
    const { filename, data } = await readModule(load, path, commonjs);
    if (seen.has(filename)) continue;
    seen.add(filename);
    size += data.length;
    if (size > 64 * 1024 * 1024) throw new Error('Plugin exceeds validation limits');
    const text = new TextDecoder().decode(data);
    if (filename.endsWith('.json')) {
      JSON.parse(text);
      yield { filename, data };
      continue;
    }
    const parsed = parseModule(text, filename, policy?.dependencies);
    for (const [specifier, kind] of parsed.imports) {
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
      const target = posix.join(posix.dirname(filename), specifier);
      if (
        target.startsWith('../') ||
        target === '..' ||
        target.includes('\\') ||
        target.split('/').includes('node_modules')
      )
        throw new Error('Import escapes the plugin: ' + specifier);
      if (policy && filename.startsWith('ui/') && !policy.uiFiles.has(target))
        throw new Error('Undeclared UI import: ' + target);
      enqueue(target, kind === 'require');
    }
    yield { filename, data, parsed };
  }
}

/** Preflight the built files, without installing dependencies or loading the submitted code. */
export async function validatePluginPackage(input: string) {
  const root = resolve(input);
  const archive = root.endsWith('.tgz') ? await readNpmArchive(root) : undefined;
  return validatePluginFiles(
    (path) => (archive ? Promise.resolve(archive.get(path)) : readPackageAsset(root, path)),
    { directory: !archive },
  );
}

/** The desktop shares the offline CLI checks and executes only self-contained, reviewed files. */
export async function validatePluginFiles(
  load: ReadSource,
  options: { directory: boolean; trial?: boolean },
) {
  const checked = new Set<string>();
  const warnings = new Set<string>();
  async function read(path: string) {
    const bytes = await load(path);
    if (!bytes) throw new Error('Missing npm archive file: ' + path);
    checked.add(path);
    return bytes;
  }
  const { raw, metadata, policy, bytes } = await inspectPluginPackage(read);
  const deps = checkAuthorDependencies(raw);
  const {
    name,
    version,
    hhPlugin: { entry, export: key, ui, kind, runtimeApi },
  } = metadata;
  const permissions = [...(policy.permissions ?? [])];
  if (kind === 'extension' && permissions.includes('channel:register'))
    throw new Error('Invalid extension permissions');

  const uiFiles = new Set((ui?.files ?? []).map((f) => 'ui/' + f.path));
  const entries = [entry, ...[...uiFiles].filter((path) => path.endsWith('.js'))];
  let pluginId: string | undefined;
  const modules = pluginModules(entries, async (path) => (path === entry ? bytes : load(path)), {
    dependencies: deps,
    uiFiles,
  });
  for await (const { filename, parsed } of modules) {
    checked.add(filename);
    if (!parsed) continue;
    const { program, imports, computed } = parsed;
    if (computed) warnings.add('Computed imports require a runtime check: ' + filename);
    for (const specifier of imports.keys()) {
      if (specifier.startsWith('./') || specifier.startsWith('../') || isBuiltin(specifier))
        continue;
      if (options.trial)
        throw new Error('Bundle runtime dependencies before starting a local trial');
      if (!deps.has(dependencyName(specifier)))
        throw new Error('Undeclared runtime dependency: ' + specifier);
    }
    if (filename !== entry) continue;
    const value = staticManifest(program, key, kind);
    if (value === undefined) {
      warnings.add('Dynamic definition: verify the manifest and grants in a local trial.');
    } else {
      const manifest = inspectServerManifest(value, kind, version);
      checkPermissions({ manifest: { ...manifest, ...(ui && { ui }) }, ...policy });
      if (options.trial)
        for (const capability of manifest.capabilities ?? [])
          if (capability !== 'storage:intercept' && !permissions.includes(capability))
            permissions.push(capability);
      pluginId = manifest.id;
    }
  }
  if (options.directory) {
    for (const file of checked) if (file !== 'package.json') checkFiles(raw.files, file);
  }
  return {
    valid: true,
    name,
    version,
    kind,
    entry,
    pluginId,
    permissions,
    runtimeApi,
    runtimeApiVersion: pluginRuntimeApiVersion,
    uiFiles: ui?.files.length ?? 0,
    checkedFiles: checked.size,
    warnings: [...warnings],
  };
}
