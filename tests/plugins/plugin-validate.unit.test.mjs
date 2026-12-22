import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { inspectPluginTrial } from '@hi-harness/plugin-sdk';
import { validatePluginPackage } from '../../packages/plugin-sdk/dist/validate.js';
import { pnpmCommand } from '../../scripts/dev/workspaces.mjs';

const cli = fileURLToPath(new URL('../../packages/client-sdk/dist/cli.js', import.meta.url));
const exec = promisify(execFile);
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hh-validate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'plugin');
  await cp(new URL('../fixtures/clock/', import.meta.url), root, { recursive: true });
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const entry = await readFile(join(root, 'index.js'), 'utf8');
  const write = (file, data) => writeFile(join(root, file), data);
  const save = (data = pkg) => write('package.json', JSON.stringify(data));
  const pack = async () => {
    const [cmd, args] = pnpmCommand(['pack', '--pack-destination', dir]);
    await exec(cmd, args, { cwd: root });
    return join(dir, 'example-clock-1.2.3.tgz');
  };
  return { dir, root, pkg, entry, write, save, pack };
}

test('desktop trials bound the expanded tarball independently of offline validation', async (t) => {
  const { pkg, write, save, pack } = await fixture(t);
  pkg.files.push('unused.dat');
  await save();
  await write('unused.dat', Buffer.alloc(8 * 1024 * 1024));
  const path = await pack();
  const bytes = await readFile(path);
  assert.ok(bytes.length < 8 * 1024 * 1024);
  assert.equal((await validatePluginPackage(path)).valid, true);
  await assert.rejects(inspectPluginTrial({ archive: bytes.toString('base64') }), {
    code: 'invalid_request',
  });
});

test('hh plugin validate checks the built directory and real archive without running the plugin or requiring a Runtime', async (t) => {
  const { root, dir, pkg, entry, save, write, pack } = await fixture(t);
  const marker = join(dir, 'imported');
  pkg.hhPlugin.runtimeApi = '^1';
  pkg.dependencies = { '@hi-harness/plugin-sdk': '^0.1.1' };
  await save();
  await write(
    'index.js',
    `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'executed');
    import {defineExtension} from '@hi-harness/plugin-sdk';
    ${entry.replace('export default {', 'export default defineExtension({').trim().replace(/};$/, '});')}`,
  );
  const run = (...args) =>
    exec(process.execPath, [cli, 'plugin', 'validate', ...args], {
      cwd: root,
      env: { ...process.env, HH_URL: '', HH_API_TOKEN: '' },
    });
  const verified = JSON.parse((await run()).stdout);
  assert.equal(verified.valid, true);
  assert.equal(verified.pluginId, 'test-clock');
  assert.equal(verified.uiFiles, 2);
  assert.equal(verified.runtimeApiVersion, '1.1.0');
  assert.deepEqual(verified.warnings, []);
  const tgz = await pack();
  assert.deepEqual(JSON.parse((await run(tgz)).stdout), verified);
  await assert.rejects(access(marker), { code: 'ENOENT' });
  await assert.rejects(run(root, root), /Usage: hh plugin validate/);
  pkg.files = ['index.js'];
  await save();
  await assert.rejects(run(root), (e) => e.code === 1 && e.stderr.includes('files excludes ui/'));
  await assert.rejects(run(await pack()), /Missing npm archive file: ui/);
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('validator applies loader rules for permissions, identity, exports, Runtime API and UI integrity', async (t) => {
  const { root, pkg, entry, save, write } = await fixture(t);
  const validate = () => validatePluginPackage(root);
  for (const [change, expected] of [
    [{ permissions: ['secrets:manage'] }, /permissions do not match/],
    [{ permissions: ['storage:intercept:*'] }, /permissions/],
    [{ runtimeApi: '^2' }, /requires Runtime API/],
    [{ runtimeApi: 'not-semver' }, /SemVer range/],
    [{ entry: '../index.js' }, /entry/],
    [{ entry: 'absent.js' }, /absent.js/],
    [{ export: 'missing' }, /Missing plugin export/],
    [{ kind: 'channel' }, /kind does not match/],
  ]) {
    await save({ ...pkg, hhPlugin: { ...pkg.hhPlugin, ...change } });
    await assert.rejects(validate, expected);
  }
  await save({ ...pkg, version: '1.2.4' });
  await assert.rejects(validate, /manifest version/);
  await save();
  await write('index.js', entry.replace('http:register', 'secrets:manage'));
  await assert.rejects(validate, /permissions do not match/);
  await write('index.js', entry.replace('contractVersion: 1', 'contractVersion: 2'));
  await assert.rejects(validate, /contractVersion/);
  await write('index.js', 'export default {};');
  await assert.rejects(validate, /factory/);
  await write('index.js', 'export default makePlugin();');
  assert.equal((await validate()).warnings.length, 1);
  await write('index.js', entry);
  await write('ui/style.css', 'changed');
  await assert.rejects(validate, /integrity.*style.css/);
});

test('spread and computed plugin factories defer validation until the Runtime loads them', async (t) => {
  const { root, pkg, write, save, pack } = await fixture(t);
  delete pkg.hhPlugin.ui;
  await save();
  for (const factory of ['[key]: base.create', '...base']) {
    await write(
      'index.js',
      `
      const base = { create() {} };
      const key = 'create';
      const manifest = { id: 'clock', version: '1.2.3', kind: 'extension', contractVersion: 1, implementation: 'implemented' };
      export default { ${factory}, manifest };
    `,
    );
    const result = await validatePluginPackage(root);
    assert.match(result.warnings.join(' '), /Dynamic definition/);
    assert.equal(result.pluginId, undefined);
  }
  const review = await inspectPluginTrial({
    archive: (await readFile(await pack())).toString('base64'),
  });
  assert.equal(review.name, pkg.name);
  assert.equal(review.pluginId, undefined);
});

test('public author dependencies exclude host packages, aliases, undeclared imports and internal SDK exports', async (t) => {
  const { root, pkg, entry, save, write } = await fixture(t);
  const validate = () => validatePluginPackage(root);
  for (const key of [
    'dependencies',
    'optionalDependencies',
    'devDependencies',
    'peerDependencies',
  ]) {
    await save({ ...pkg, [key]: { '@hi-harness/contracts': '1.0.0' } });
    await assert.rejects(validate, /Private hi harness dependency/);
  }
  await save({ ...pkg, dependencies: { alias: 'npm:@hi-harness/storage@1.0.0' } });
  await assert.rejects(validate, /Private hi harness dependency/);
  for (const spec of [
    '../helper',
    './helper',
    '/tmp/helper',
    '~/.local/helper',
    'C:\\local\\helper',
  ]) {
    await save({ ...pkg, dependencies: { helper: spec } });
    await assert.rejects(validate, /Non-portable dependency/);
  }
  pkg.files.push('helper.js');
  pkg.dependencies = {
    '@hi-harness/plugin-sdk': '^0.1.1',
    'ordinary-package': '1.0.0',
    'sdk-alias': 'npm:@hi-harness/plugin-sdk@^0.1.1',
  };
  await save();
  await write('index.js', "import './helper.js';\n" + entry);
  for (const [code, expected] of [
    ["export * from '@hi-harness/plugin-sdk/channel-worker'", /Private hi harness/],
    ["import {createPluginHost} from '@hi-harness/plugin-sdk'", /not published/],
    ["import * as sdk from '@hi-harness/plugin-sdk'; sdk.createPluginHost()", /not published/],
    ["import * as sdk from 'sdk-alias'; sdk['createPluginHost']()", /not published/],
    ["import * as sdk from 'sdk-alias'; const {createPluginHost} = sdk", /not published/],
    ["import {createPluginHost} from 'sdk-alias'", /not published/],
    ["export {defineExtension} from 'sdk-alias/browser'", /not published/],
    ["import 'sdk-alias/channel-worker'", /Private hi harness/],
    ["const {createPluginHost} = await import('sdk-alias')", /not published/],
    ["require('sdk-alias').createPluginHost()", /not published/],
    ["import('@hi-harness/storage')", /Private hi harness/],
    ["require('@hh/contracts')", /Private hi harness/],
    ["import '../host.js'", /escapes/],
    ["import 'missing'", /Undeclared runtime/],
  ]) {
    await write('helper.js', code);
    await assert.rejects(validate, expected);
  }
  await write(
    'helper.js',
    "import 'ordinary-package';import {mediaServices} from 'sdk-alias/browser';" +
      "import * as sdk from '@hi-harness/plugin-sdk'; sdk.defineExtension({});" +
      'function example(sdk){ return sdk.createPluginHost(); }',
  );
  assert.equal((await validate()).valid, true);
});

test('CommonJS resolves relative JS and JSON files consistently in directories and archives', async (t) => {
  const { root, pkg, save, write, pack } = await fixture(t);
  pkg.type = 'commonjs';
  pkg.hhPlugin = { kind: 'extension', entry: 'plugin.cjs' };
  pkg.files = ['plugin.cjs', 'helper.js', 'data.json'];
  const plugin =
    "module.exports = {manifest:{id:'clock',kind:'extension',version:'1.2.3',contractVersion:1,implementation:'implemented'},create(){}};";
  await save();
  await write('plugin.cjs', "require('./helper');" + plugin);
  await write('helper.js', "require('./data');");
  await write('data.json', '{"x":1}');
  const verified = await validatePluginPackage(root);
  assert.equal(verified.checkedFiles, 4);
  const archive = await pack();
  assert.deepEqual(await validatePluginPackage(archive), verified);
  const review = await inspectPluginTrial({
    archive: (await readFile(archive)).toString('base64'),
  });
  assert.equal(review.pluginId, 'clock');
  await write('helper.js', "require('../outside');");
  await assert.rejects(validatePluginPackage(root), /escapes/);
  await write('helper.js', "require('./data');");
  await write('plugin.cjs', "require('./helper'); import('./helper');" + plugin);
  await assert.rejects(validatePluginPackage(root), /helper/);
});

test('channel validation supports named exports and CommonJS and checks channel grants', async (t) => {
  const { root, pkg, save, write } = await fixture(t);
  const ui = structuredClone(pkg.hhPlugin.ui);
  const definition =
    "{manifest:{id:'news',kind:'channel',version:'1.2.3',contractVersion:1,implementation:'implemented'},async create(){}}";
  pkg.hhPlugin = { kind: 'channel', entry: 'index.js', export: 'news' };
  await save();
  await write('index.js', 'export const news = ' + definition + ';');
  assert.equal((await validatePluginPackage(root)).pluginId, 'news');
  pkg.hhPlugin = { kind: 'channel', entry: 'plugin.cjs' };
  pkg.files = ['plugin.cjs'];
  await save();
  await write('plugin.cjs', 'module.exports = ' + definition + ';');
  assert.deepEqual((await validatePluginPackage(root)).permissions, ['channel:register']);
  pkg.hhPlugin.permissions = ['http:register'];
  await save();
  await assert.rejects(validatePluginPackage(root), /channel permissions/);

  pkg.files.push('ui');
  pkg.hhPlugin.permissions = ['channel:register', 'secrets:manage', 'http:register'];
  const slot = ui.contributions[0];
  Object.assign(slot, { kind: 'slot', target: 'connections.detail.news' });
  pkg.hhPlugin.ui = ui;
  await save();
  await write(
    'plugin.cjs',
    `const kind='channel'; module.exports = {
    manifest:{id:'news',kind,version:'1.2.3',contractVersion:1,implementation:'implemented',capabilities:['http:register','secrets:manage']},
    setup(){return {async create(){}}}
  };`,
  );
  assert.equal((await validatePluginPackage(root)).pluginId, 'news');
  slot.target = 'connections.detail.other';
  await save();
  await assert.rejects(validatePluginPackage(root), /own connection details/);
  slot.target = 'connections.detail.news';
  pkg.hhPlugin.permissions = ['channel:register', 'http:register'];
  await save();
  await assert.rejects(validatePluginPackage(root), /channel permissions/);
});
