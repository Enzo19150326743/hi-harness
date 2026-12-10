import { existsSync } from 'node:fs';
import { readdir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const libraries = new Set([
  'openai',
  '@anthropic-ai/sdk',
  'rxjs',
  'zod',
  'gpt-tokenizer',
  'typebox',
  'lib0',
  'slate',
  'yjs',
  'ajv',
  'diff',
  'yaml',
  'undici',
]);
const scopes = new Set(['@sentry', '@opentelemetry', '@aws-sdk', '@smithy']);
const metadata = /(?:\.tsbuildinfo|\.(?:[cm]?js|d\.[cm]?ts)\.map|\.d\.[cm]?ts)$/;
const excludedTrees = new Map([
  ['gifuct-js', new Set(['demo'])],
  [
    'zod',
    new Set(['src/v3/tests', 'src/v4/classic/tests', 'src/v4/core/tests', 'src/v4/mini/tests']),
  ],
]);

async function trimPackage(root, name) {
  const trimMetadata = libraries.has(name) || scopes.has(name.split('/')[0]);
  const trees = excludedTrees.get(name);
  if (!trimMetadata && !trees) return 0;

  let count = 0;
  async function visit(relative, excluded) {
    for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
      const child = relative ? relative + '/' + entry.name : entry.name;
      const path = join(root, child);
      if (entry.isDirectory()) {
        if (!excluded && entry.name === 'node_modules') continue;
        const drop = excluded || trees?.has(child);
        await visit(child, drop);
        if (drop) await rmdir(path);
      } else if (excluded || (entry.isFile() && trimMetadata && metadata.test(entry.name))) {
        await unlink(path);
        count++;
      }
    }
  }
  await visit('', false);
  return count;
}

// pnpm's isolated layout stores packages in .pnpm. The hoisted layout can nest dependencies.
export async function trimPackagedDependencies(modules, { hoisted = false } = {}) {
  async function trimInstalledPackage(root, name) {
    const count = await trimPackage(root, name);
    const nested = join(root, 'node_modules');
    return hoisted && existsSync(nested)
      ? count + (await trimPackagedDependencies(nested, { hoisted }))
      : count;
  }

  let count = 0;
  for (const entry of await readdir(modules, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(modules, entry.name);
    if (entry.name === '.pnpm') {
      for (const variant of await readdir(path, { withFileTypes: true })) {
        if (variant.isDirectory() && variant.name !== 'node_modules')
          count += await trimPackagedDependencies(join(path, variant.name, 'node_modules'));
      }
    } else if (entry.name.startsWith('@')) {
      for (const pkg of await readdir(path, { withFileTypes: true })) {
        if (pkg.isDirectory())
          count += await trimInstalledPackage(join(path, pkg.name), entry.name + '/' + pkg.name);
      }
    } else {
      count += await trimInstalledPackage(path, entry.name);
    }
  }
  return count;
}
