import assert from 'node:assert/strict';
import { authorExports } from '../dist/author-boundary.js';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { rollup } from 'rollup';
import { dts } from 'rollup-plugin-dts';

const file = (path) => fileURLToPath(new URL(path, import.meta.url));
const output = file('../dist/npm/');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const [entry, source] of [
  ['index', 'author'],
  ['browser', 'browser'],
]) {
  for (const suffix of ['js', 'd.ts']) {
    const bundle = await rollup({
      input: file('../dist/' + source + '.' + suffix),
      external: ['zod', /^node:/],
      plugins:
        suffix === 'd.ts'
          ? [dts({ respectExternal: true, tsconfig: file('../tsconfig.json') })]
          : [
              {
                name: 'channel-contract',
                resolveId(id) {
                  if (id === '@hi-harness/contracts/channel')
                    return { id: fileURLToPath(import.meta.resolve(id)), moduleSideEffects: false };
                },
              },
            ],
      onwarn(warning, report) {
        if (warning.code === 'UNRESOLVED_IMPORT') throw new Error(warning.message);
        report(warning);
      },
    });
    try {
      const result = await bundle.write({ file: output + entry + '.' + suffix, format: 'es' });
      for (const chunk of result.output) {
        if (chunk.type !== 'chunk') continue;
        const specifier = '@hi-harness/plugin-sdk' + (entry === 'index' ? '' : '/browser');
        if (suffix === 'js')
          assert.deepEqual(
            [...chunk.exports].sort(),
            [...authorExports[specifier]].sort(),
            'Review the public SDK exports',
          );
        for (const dependency of [...chunk.imports, ...chunk.dynamicImports])
          assert.doesNotMatch(
            dependency,
            /^@(?:hi-harness|hh)\//,
            'SDK bundle depends on a private package',
          );
      }
    } finally {
      await bundle.close();
    }
  }
}
for (const name of ['package.json', 'README.md']) await copyFile(file(name), output + name);
await copyFile(file('../../../LICENSE'), output + 'LICENSE');
