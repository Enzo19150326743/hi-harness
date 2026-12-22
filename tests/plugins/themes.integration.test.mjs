import { createThemeTools } from '../../apps/runtime-service/dist/bootstrap/conversations/theme-tools.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { readSkillDocument, readSkillFile } from '../../packages/skills/dist/index.js';
import { compactPluginAssets } from '../../scripts/build/compact-runtime.mjs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs/promises';
import { crc32, deflateRawSync } from 'node:zlib';
import {
  assetContentDigest,
  createManagedThemes,
  createPluginRegistry,
  loadInstalledPlugins,
} from '../../packages/plugin-sdk/dist/index.js';
const { zipSync, unzipSync } = createRequire(resolve('packages/plugin-sdk/package.json'))('fflate');
const manifest = {
  kind: 'theme',
  contractVersion: 1,
  id: 'test-theme',
  version: '1.0.0',
  name: 'Sample',
};
// A 1x1 lossless WebP, independent of the bundled themes.
const previewWebp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
const context = (accountId) => ({ scope: { accountId, tenantId: 'test', agentId: 'main' } });
const archive = (theme) => zipSync({ 'theme.json': Buffer.from(JSON.stringify(theme)) });
test('declarative themes register without loading code and imports are account scoped', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-themes-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const file = join(root, 'catalog.json');
  const contentDigest = assetContentDigest(manifest, []);
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      plugins: [{ manifest, files: [], assets: '../node_modules/test-theme', contentDigest }],
    }),
  );
  const installed = await loadInstalledPlugins(file, () =>
    assert.fail('asset plugins must not execute code'),
  );
  const registry = createPluginRegistry();
  installed.register(registry);
  assert.equal(registry.list()[0].manifest.kind, 'theme');
  const open = () => createManagedThemes(installed.themes(registry), root);
  const themes = open(),
    a = context('one'),
    b = context('two');
  await assert.rejects(themes.importArchive(a, archive(manifest), null), { code: 'conflict' });
  const theme = { ...manifest, id: 'my-theme' };
  const gif = { ...theme, preview: 'assets/test.gif' };
  const withGif = (image) =>
    zipSync({ 'theme.json': Buffer.from(JSON.stringify(gif)), [gif.preview]: image });
  await assert.rejects(themes.importArchive(a, withGif(Buffer.from('not an image')), null), {
    code: 'invalid_request',
  });
  const bytes = withGif(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));
  const item = await themes.importArchive(a, bytes, null);
  assert.equal((await open().catalog(a)).items.length, 2);
  assert.equal((await open().catalog(b)).items.length, 1);
  assert.deepEqual(
    Buffer.from(await open().exportArchive(a, theme.id, item.contentDigest)),
    Buffer.from(bytes),
  );
  await assert.rejects(themes.importArchive(a, archive({ ...theme, name: 'Changed' }), null), {
    code: 'conflict',
  });
  await assert.rejects(themes.remove(a, theme.id, contentDigest), { code: 'conflict' });
  await assert.rejects(
    themes.importArchive(a, archive({ ...theme, preview: '../bad.png' }), null),
    { code: 'invalid_request' },
  );
  await themes.remove(a, theme.id, item.contentDigest);
  assert.equal((await open().catalog(a)).items.length, 1);
});

test('compact runtime keeps theme resources loadable only under their own directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-runtime-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const dist = join(root, 'dist');
  const path = 'assets/image.webp';
  const bytes = previewWebp;
  await mkdir(join(root, 'node_modules/test-theme/assets'), { recursive: true });
  await writeFile(join(root, 'node_modules/test-theme', path), bytes);
  const theme = { ...manifest, preview: path };
  const files = [{ path, sha256: createHash('sha256').update(bytes).digest('hex') }];
  const plugin = {
    manifest: theme,
    files,
    assets: '../node_modules/test-theme',
    contentDigest: assetContentDigest(theme, files),
  };
  await compactPluginAssets(dist, plugin);
  assert.equal(plugin.assets, './themes/test-theme');
  const file = join(dist, 'catalog.json');
  async function load(assets) {
    await writeFile(file, JSON.stringify({ version: 1, plugins: [{ ...plugin, assets }] }));
    return loadInstalledPlugins(file, () => assert.fail('unexpected code'));
  }
  const installed = await load(plugin.assets);
  const registry = createPluginRegistry();
  installed.register(registry);
  const port = installed.themes(registry);
  assert.match((await port.catalog())[0].previewUrl, /^data:image/);
  assert.ok((await port.exportArchive(theme.id, plugin.contentDigest)).length);
  for (const invalid of ['./themes/other', './pets/test-theme', './themes/../test-theme'])
    await assert.rejects(load(invalid));
});

test('built-in theme builder produces an importable archive with only declared images', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-builder-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const skill = 'hh-theme-builder';
  const { skillRoot } = await readSkillDocument(root, skill);
  const example = JSON.parse(await readSkillFile(root, skill, 'examples/theme.json'));
  const assets = join(root, 'assets');
  await mkdir(assets);
  await writeFile(join(assets, 'secret.txt'), 'not part of the theme');
  const image = 'assets/leaf.gif';
  await writeFile(
    join(root, image),
    Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
  );
  const output = join(root, 'theme.zip');
  const pack = () =>
    execFileSync(
      process.platform === 'win32' ? 'python' : 'python3',
      [join(skillRoot, 'scripts/pack.py'), root, output],
      { stdio: 'pipe' },
    );
  const save = (preview) =>
    writeFile(join(root, 'theme.json'), JSON.stringify({ ...example, preview }));
  await save('../secret.gif');
  assert.throws(pack, /Invalid theme image path/);
  await save(image);
  pack();
  const bytes = await readFile(output);
  assert.equal(bytes.includes('secret.txt'), false);
  const catalog = join(root, 'catalog.json');
  await writeFile(catalog, JSON.stringify({ version: 1, plugins: [] }));
  const installed = await loadInstalledPlugins(catalog, () => assert.fail('unexpected code'));
  const themes = createManagedThemes(installed.themes(createPluginRegistry()), root);
  const item = await themes.importArchive(context('builder'), bytes, null);
  assert.equal(item.manifest.id, example.id);
  assert.match(item.previewUrl, /^data:image\/gif/);
});

test('agent themes require a user run, persist selection without a desktop and protect builtins and replacements', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-agent-theme-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalog = join(root, 'catalog.json');
  await writeFile(catalog, JSON.stringify({ version: 1, plugins: [] }));
  const installed = await loadInstalledPlugins(catalog, () => assert.fail('unexpected code'));
  const builtin = installed.themes(createPluginRegistry());
  const themes = createManagedThemes(
    {
      ...builtin,
      reserved: (id) => id === 'official-default',
      catalog: async () => [
        {
          manifest: { ...manifest, id: 'official-default' },
          builtin: true,
          contentDigest: 'a'.repeat(64),
        },
      ],
    },
    root,
  );
  const ctx = { ...context('one'), principalId: 'one' };
  let text;
  const tools = createThemeTools(
    themes,
    () => ({
      get: async () => ({ purpose: 'main' }),
      humanInputsForRun: async () => (text ? [{ text }] : []),
    }),
    async () => root,
  );
  const call = async (name, input, origin = {}) =>
    (
      await tools.invoke(ctx, {
        name,
        input,
        callId: '1',
        origin: { runId: 'r', conversationId: 'c', ...origin },
      })
    ).output;
  const file = join(root, 'tea.json');
  await writeFile(file, JSON.stringify({ ...manifest, name: 'Tea Garden' }));
  const args = { path: file };
  assert.equal(
    (await call('theme_import', args, { freshBackground: true })).error,
    'main_chat_required',
  );
  assert.equal((await call('theme_import', args)).error, 'direct_user_instruction_required');
  text = 'import Tea Garden';
  assert.equal(
    (await call('theme_import', { ...args, path: '../outside.zip' })).error,
    'use_workspace_zip_or_json',
  );
  assert.equal((await call('theme_import', { ...args, apply: false })).selected, false);
  const item = (await call('theme_list', {})).items.find((i) => !i.builtin);
  assert.equal(item.id, manifest.id);
  const changes = [];
  const stop = themes.subscribe(ctx, (event) => changes.push(event.type));
  assert.equal((await call('theme_import', { ...args, apply: false })).selected, false);
  assert.equal((await call('theme_list', {})).currentId, 'official-default');
  assert.equal((await call('theme_import', args)).selected, true);
  assert.equal((await call('theme_list', {})).currentId, item.id);
  text = 'switch to official-default';
  assert.equal((await call('theme_apply', { id: 'official-default' })).selected, true);
  text = 'delete official-default';
  assert.equal(
    (
      await call('theme_delete', {
        id: 'official-default',
        contentDigest: 'a'.repeat(64),
      })
    ).error,
    'builtin_theme',
  );
  const deletion = { id: item.id, contentDigest: item.contentDigest };
  text = undefined;
  assert.equal((await call('theme_delete', deletion)).error, 'direct_user_instruction_required');
  assert.equal(
    (await call('theme_apply', { id: item.id })).error,
    'direct_user_instruction_required',
  );
  text = 'Apply Tea Garden';
  assert.equal((await call('theme_apply', { id: item.id })).selected, true);
  text = 'Delete this theme';
  assert.equal((await call('theme_delete', deletion)).deleted, true);
  text = 'Import Tea Garden again';
  await call('theme_import', args);
  text = 'delete Tea Garden';
  assert.equal(
    (await call('theme_delete', { ...deletion, contentDigest: 'b'.repeat(64) })).error,
    'conflict',
  );
  await themes.apply(ctx, 'official-default', 'a'.repeat(64));
  text = '再试试';
  assert.equal((await call('theme_delete', deletion)).deleted, true);
  assert.equal((await call('theme_list', {})).items.length, 1);
  assert.ok(changes.length && changes.every((type) => type === 'theme.catalog'));
  stop();
});

test('managed imports validate dimensions and notify only after committed changes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-images-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ctx = context('qa');
  const events = [];
  const themes = createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  themes.subscribe(ctx, (event) => events.push(event.type));
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  const files = {};
  function asset() {
    const name = 'assets/test-' + Object.keys(files).length + '.gif';
    files[name] = gif;
    return name;
  }
  const mode = () => ({
    backgrounds: Object.fromEntries(
      ['chat', 'window', 'sidebar'].map((key) => [key, { image: asset() }]),
    ),
  });
  const theme = {
    ...manifest,
    light: mode(),
    dark: mode(),
    preview: asset(),
    decorations: { chatBottomRight: { image: asset() } },
  };
  const pack = () => zipSync({ 'theme.json': Buffer.from(JSON.stringify(theme)), ...files });
  files[theme.preview] = gif.subarray(0, 13);
  await assert.rejects(themes.importArchive(ctx, pack(), null), { code: 'invalid_request' });
  files[theme.preview] = Buffer.concat([gif.subarray(0, 26), Buffer.of(59)]);
  await assert.rejects(themes.importArchive(ctx, pack(), null), { code: 'invalid_request' });
  const large = Buffer.from(gif);
  large.writeUInt16LE(8193, 6);
  files[theme.preview] = large;
  await assert.rejects(themes.importArchive(ctx, pack(), null), { code: 'invalid_request' });
  assert.equal(events.length, 0);
  files[theme.preview] = gif;
  const item = await themes.importArchive(ctx, pack(), null);
  await themes.importArchive(ctx, pack(), null);
  await assert.rejects(themes.remove(ctx, manifest.id, 'a'.repeat(64)), { code: 'conflict' });
  await themes.remove(ctx, manifest.id, item.contentDigest);
  assert.deepEqual(events, ['theme.catalog', 'theme.catalog']);
});

test('local selection survives restart, protects replacements and resets only on active removal', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-current-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = () => createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  const themes = open(),
    ctx = context('one'),
    other = context('other');
  const changes = [];
  const stop = themes.subscribe(ctx, (event) => changes.push(event));
  themes.subscribe(other, () => assert.fail('cross-account notification'));
  const first = await themes.importArchive(ctx, archive(manifest), null);
  const second = await themes.importArchive(ctx, archive({ ...manifest, id: 'second' }), null);
  await themes.apply(ctx, manifest.id, first.contentDigest);
  await assert.rejects(themes.apply(ctx, 'second', second.contentDigest, first.contentDigest), {
    code: 'conflict',
  });
  assert.equal((await open().catalog(ctx)).currentId, manifest.id);
  assert.equal((await open().catalog(other)).currentId, 'official-default');
  await assert.rejects(themes.apply(ctx, manifest.id, second.contentDigest), { code: 'conflict' });
  await themes.remove(ctx, 'second', second.contentDigest);
  assert.equal((await themes.catalog(ctx)).currentId, manifest.id);
  await themes.remove(ctx, manifest.id, first.contentDigest);
  assert.equal((await open().catalog(ctx)).currentId, 'official-default');
  assert.equal(changes.length, 5);
  stop();
});
test('installing a custom theme cannot reactivate a retired built-in selection', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-retired-theme-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const builtin = { manifest, builtin: true, contentDigest: 'a'.repeat(64) };
  const old = createManagedThemes(
    { reserved: (id) => id === manifest.id, catalog: async () => [builtin] },
    root,
  );
  const open = () => createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  for (const startup of [true, false]) {
    const ctx = context(startup ? 'desktop' : 'agent');
    await old.apply(ctx, manifest.id, builtin.contentDigest);
    const themes = open();
    if (startup) {
      assert.equal((await themes.catalog(ctx)).currentId, 'official-default');
      const { assetDirectory } = await import('../../packages/plugin-sdk/dist/asset-packages.js');
      assert.equal(
        await readFile(join(assetDirectory(root, ctx), 'current.txt'), 'utf8'),
        'official-default',
      );
    }
    const item = await themes.importArchive(ctx, archive(manifest), null);
    assert.equal((await open().catalog(ctx)).currentId, 'official-default');
    await themes.apply(ctx, manifest.id, item.contentDigest);
    await themes.importArchive(ctx, archive(manifest), null);
    assert.equal((await open().catalog(ctx)).currentId, manifest.id);
  }
});
test('reading an incompatible archive never permits overwriting it without removal', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-legacy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ctx = context('qa');
  const open = () => createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  const { assetDirectory } = await import('../../packages/plugin-sdk/dist/asset-packages.js');
  const dir = join(assetDirectory(root, ctx), manifest.id);
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'theme.zip');
  const legacy = archive({
    ...manifest,
    light: { backgrounds: { chat: { image: 'assets/a.webp', motion: 'assets/b.webp' } } },
  });
  await writeFile(file, legacy);
  for (const listed of [false, true]) {
    const themes = open();
    if (listed) assert.equal((await themes.catalog(ctx)).items[0].invalid, true);
    await assert.rejects(themes.importArchive(ctx, archive(manifest), null), { code: 'conflict' });
    assert.deepEqual(await readFile(file), Buffer.from(legacy));
  }
  const themes = open();
  const [broken] = (await themes.catalog(ctx)).items;
  await assert.rejects(themes.apply(ctx, manifest.id, broken.contentDigest), { code: 'conflict' });
  await themes.remove(ctx, manifest.id, broken.contentDigest);
  await themes.importArchive(ctx, archive(manifest), null);
  assert.equal((await themes.catalog(ctx)).items[0].manifest.name, manifest.name);
});

test('local preferences survive restart and are cleared on removal without a desktop', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-prefs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ctx = context('qa'),
    other = context('other');
  const base = {
    manifest: { ...manifest, id: 'official-default' },
    contentDigest: 'a'.repeat(64),
    builtin: true,
  };
  const open = () =>
    createManagedThemes(
      { reserved: (id) => id === base.manifest.id, catalog: async () => [base] },
      root,
    );
  const themes = open();
  const { contentDigest } = await themes.importArchive(ctx, archive(manifest), null);
  const id = manifest.id;
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  const image = 'assets/wall.gif';
  const pack = (patch, files = {}) =>
    zipSync({
      'preferences.json': Buffer.from(JSON.stringify({ id, contentDigest, ...patch })),
      ...files,
    });
  const prefs = pack(
    { light: { image }, dark: null, colors: { accent: 'red', mainChatCardColor: 'default' } },
    { [image]: gif },
  );
  await themes.savePreferences(ctx, prefs);
  assert.deepEqual(
    Buffer.from(await open().preferences(ctx, id, contentDigest)),
    Buffer.from(prefs),
  );
  assert.equal((await themes.preferences(other, id, contentDigest)).length, 0);
  await assert.rejects(themes.savePreferences(other, prefs), { code: 'conflict' });
  await themes.savePreferences(ctx, pack({ light: { image, opacity: 0.7 } }));
  const merged = unzipSync(await open().preferences(ctx, id, contentDigest));
  assert.deepEqual(Buffer.from(merged[image]), gif);
  assert.equal(JSON.parse(Buffer.from(merged['preferences.json'])).light.opacity, 0.7);
  await assert.rejects(
    themes.savePreferences(ctx, pack({ light: { image: 'assets/missing.gif' } })),
    {
      code: 'invalid_request',
    },
  );
  await assert.rejects(themes.savePreferences(ctx, pack({ contentDigest: 'b'.repeat(64) })), {
    code: 'conflict',
  });
  await themes.apply(ctx, id, contentDigest);
  await themes.apply(ctx, base.manifest.id, base.contentDigest, contentDigest);
  assert.equal((await themes.catalog(ctx)).currentId, base.manifest.id);
  await assert.rejects(themes.apply(ctx, base.manifest.id, base.contentDigest, contentDigest), {
    code: 'conflict',
  });
  await themes.remove(ctx, id, contentDigest);
  await themes.importArchive(ctx, archive(manifest), null);
  assert.equal((await themes.preferences(ctx, id, contentDigest)).length, 0);
  await themes.savePreferences(ctx, prefs);
  await themes.savePreferences(ctx, pack({}));
  assert.equal((await themes.preferences(ctx, id, contentDigest)).length, 0);
});
test('rejects a PNG with intact dimensions and trailer but broken pixel data', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-png-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const themes = createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  const image = 'assets/wall.png';
  const pixels = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
    'base64',
  );
  pixels.fill(0, 33, pixels.length - 12);
  const bytes = zipSync({
    'theme.json': Buffer.from(JSON.stringify({ ...manifest, preview: image })),
    [image]: pixels,
  });
  await assert.rejects(themes.importArchive(context('qa'), bytes, null), {
    code: 'invalid_request',
  });
});

test('rejects WebP-SVG polyglots, malformed JPEGs, bad PNG IHDR, zip bombs, and invalid account scopes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-sec-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const themes = createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  const ctx = context('sec');

  // WebP -> SVG polyglot must be rejected
  const polyglot = Buffer.from('RIFF\x20\x00\x00\x00WEBP<svg width="10" height="10">');
  await assert.rejects(
    themes.importArchive(
      ctx,
      zipSync({
        'theme.json': Buffer.from(JSON.stringify({ ...manifest, preview: 'assets/p.webp' })),
        'assets/p.webp': polyglot,
      }),
      null,
    ),
    { code: 'invalid_request' },
  );

  // Malformed JPEG with non-0xFF padding must be rejected in linear time
  const badJpeg = Buffer.alloc(64 * 1024, 0x01);
  badJpeg[0] = 0xff;
  badJpeg[1] = 0xd8;
  badJpeg[2] = 0xff;
  badJpeg[3] = 0x00;
  badJpeg[badJpeg.length - 2] = 0xff;
  badJpeg[badJpeg.length - 1] = 0xd9;
  await assert.rejects(
    themes.importArchive(
      ctx,
      zipSync({
        'theme.json': Buffer.from(JSON.stringify({ ...manifest, preview: 'assets/bad.jpg' })),
        'assets/bad.jpg': badJpeg,
      }),
      null,
    ),
    { code: 'invalid_request' },
  );

  // PNG with 0-byte IHDR and valid CRCs must be rejected
  const pngChunk = (type, payload) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), payload]);
    const header = Buffer.alloc(4);
    header.writeUInt32BE(payload.length, 0);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body) >>> 0, 0);
    return Buffer.concat([header, body, tail]);
  };
  const badIhdrPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', Buffer.alloc(0)),
    pngChunk('IDAT', Buffer.from([1, 2, 3, 4])),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  await assert.rejects(
    themes.importArchive(
      ctx,
      zipSync({
        'theme.json': Buffer.from(JSON.stringify({ ...manifest, preview: 'assets/bad.png' })),
        'assets/bad.png': badIhdrPng,
      }),
      null,
    ),
    { code: 'invalid_request' },
  );

  const imported = await themes.importArchive(
    ctx,
    zipSync({
      'theme.json': Buffer.from(JSON.stringify({ ...manifest, preview: 'assets/preview.webp' })),
      'assets/preview.webp': previewWebp,
    }),
    null,
  );
  assert.match(imported.previewUrl, /^data:image\/webp/);

  // Craft a DEFLATE zip bomb with forged small uncompressedSize in headers
  const { readAssetArchive, assetDirectory } = await import(
    '../../packages/plugin-sdk/dist/asset-packages.js'
  );
  const bombPayload = deflateRawSync(Buffer.alloc(128 * 1024, 0x41));
  const nameBuf = Buffer.from('theme.json');
  const local = Buffer.alloc(30 + nameBuf.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(Buffer.alloc(10, 0x41)) >>> 0, 14);
  local.writeUInt32LE(bombPayload.length, 18);
  local.writeUInt32LE(10, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(local, 30);
  const cdOffset = local.length + bombPayload.length;
  const cd = Buffer.alloc(46 + nameBuf.length);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(crc32(Buffer.alloc(10, 0x41)) >>> 0, 16);
  cd.writeUInt32LE(bombPayload.length, 20);
  cd.writeUInt32LE(10, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  nameBuf.copy(cd, 46);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  const bombZip = Buffer.concat([local, bombPayload, cd, eocd]);
  assert.throws(() => readAssetArchive(bombZip, 'theme'), { code: 'invalid_request' });

  // Empty account scope must be rejected
  assert.throws(() => assetDirectory(root, { scope: { tenantId: '', accountId: '' } }), {
    code: 'forbidden',
  });
});

test('theme tools expose localization and resolve relative and symlinked workspace paths', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-tools-path-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const realWorkspace = join(root, 'real-ws');
  const linkedWorkspace = join(root, 'link-ws');
  const artifactRoot = join(root, 'artifacts');
  await mkdir(realWorkspace);
  await mkdir(artifactRoot);
  await symlink(realWorkspace, linkedWorkspace);
  const official = JSON.parse(await readFile('plugins/themes/default/theme.json', 'utf8'));
  const themes = createManagedThemes(
    {
      reserved: (id) => id === official.id,
      catalog: async () => [
        { manifest: official, builtin: true, contentDigest: assetContentDigest(official, []) },
      ],
    },
    root,
  );
  const ctx = { ...context('one'), principalId: 'one' };
  const text = 'import theme';
  const tools = createThemeTools(
    themes,
    () => ({
      get: async () => ({ purpose: 'main' }),
      humanInputsForRun: async () => [{ text }],
    }),
    async () => linkedWorkspace,
  );
  const call = async (name, input) =>
    (
      await tools.invoke(ctx, {
        name,
        input,
        callId: '1',
        origin: { runId: 'r', conversationId: 'c', artifactRoot },
      })
    ).output;

  const listed = await call('theme_list', {});
  assert.equal(
    listed.items.find((i) => i.id === official.id).localization.translations.en.name,
    'Official Default',
  );

  // Relative path in workspace must not be shadowed by artifactRoot
  await writeFile(
    join(realWorkspace, 'rel.json'),
    JSON.stringify({ ...manifest, id: 'rel-theme', name: 'Relative' }),
  );
  assert.equal((await call('theme_import', { path: 'rel.json', apply: false })).installed, true);

  // Canonical path under a symlinked workspace root must be accepted
  const canonicalFile = join(await realpath(realWorkspace), 'canon.json');
  await writeFile(
    canonicalFile,
    JSON.stringify({ ...manifest, id: 'canon-theme', name: 'Canonical' }),
  );
  assert.equal((await call('theme_import', { path: canonicalFile, apply: false })).installed, true);
});

test('disabling official-default theme in plugin policy is rejected and pack.py checks contractVersion and name length', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const def = { ...manifest, id: 'official-default' };
  const file = join(root, 'catalog.json');
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      plugins: [
        {
          manifest: def,
          files: [],
          assets: '../node_modules/theme-default',
          contentDigest: assetContentDigest(def, []),
        },
      ],
    }),
  );
  const installed = await loadInstalledPlugins(file, () => assert.fail('unexpected code'));
  const registry = createPluginRegistry({ 'official-default': { enabled: false } });
  installed.register(registry);
  assert.throws(() => installed.themes(registry), /default Theme cannot be disabled/);

  const { skillRoot } = await readSkillDocument(root, 'hh-theme-builder');
  const script = join(skillRoot, 'scripts/pack.py');
  const python = process.platform === 'win32' ? 'python' : 'python3';
  await writeFile(join(root, 'theme.json'), JSON.stringify({ ...manifest, contractVersion: true }));
  assert.throws(() => execFileSync(python, [script, root, join(root, 'a.zip')], { stdio: 'pipe' }));
  await writeFile(join(root, 'theme.json'), JSON.stringify({ ...manifest, name: 'x'.repeat(65) }));
  assert.throws(() => execFileSync(python, [script, root, join(root, 'b.zip')], { stdio: 'pipe' }));
});

test('current lookup skips other packages and a full scan preserves cache hits past capacity', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ctx = context('catalog');
  const open = () => createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  const themes = open();
  let reads = 0;
  const original = fs.open;
  const spy = t.mock.method(fs, 'open', (path, ...options) => {
    if (String(path).endsWith('theme.zip')) reads++;
    return original(path, ...options);
  });
  syncBuiltinESMExports();
  t.after(() => {
    spy.mock.restore();
    syncBuiltinESMExports();
  });
  for (let i = 0; i < 80; i++) {
    const item = await themes.importArchive(ctx, archive({ ...manifest, id: 'sample-' + i }), null);
    if (i === 0) await themes.apply(ctx, item.manifest.id, item.contentDigest);
    if ([63, 64, 79].includes(i)) {
      await themes.catalog(ctx);
      reads = 0;
      const second = await themes.catalog(ctx);
      assert.equal(second.items.length, i + 1);
      assert.ok(reads <= Math.max(0, i + 1 - 64), 'warm scan reread cached archives');
    }
  }
  reads = 0;
  const startup = await open().catalog(ctx, true);
  assert.equal(reads, 1);
  assert.deepEqual(
    startup.items.map((i) => i.manifest.id),
    ['sample-0'],
  );
  assert.equal(startup.currentId, 'sample-0');
});

async function desktopFixture(t, intercept = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'hh-theme-roundtrip-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ctx = { ...context('desktop'), principalId: 'desktop', requestId: 'test', traceId: 'test' };
  const themes = createManagedThemes({ reserved: () => false, catalog: async () => [] }, root);
  const a = await themes.importArchive(ctx, archive(manifest), null);
  const b = await themes.importArchive(ctx, archive({ ...manifest, id: 'alternate' }), null);
  const { startGateway } = await import('../../packages/gateway/dist/index.js');
  const { createChatClient } = await import('../../packages/client-sdk/dist/index.js');
  const gateway = await startGateway(
    { host: '127.0.0.1', port: 0 },
    {
      status: { execution: 'external' },
      conversations: {},
      themes,
      authenticate: async () => ctx,
    },
  );
  t.after(() => gateway.close());
  const http = globalThis.fetch;
  const authorization = 'Bearer fixture';
  const client = createChatClient({
    request: async (path, method, body) => {
      const res = await http(gateway.url + path, {
        method,
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.ok, true, path);
      return res.json();
    },
  });
  const apply = (item) => client.applyTheme(item.manifest.id, item.contentDigest);
  await apply(a);
  const { rememberIdentity } = await import(
    '../../apps/desktop/dist/renderer/host/account-client.js'
  );
  const { connectThemes, selectTheme, refreshThemes, current, personalize } = await import(
    '../../apps/desktop/dist/renderer/app/themes/desktop-theme.js'
  );
  const writes = [];
  let stop;
  function close() {
    stop?.();
    stop = undefined;
  }
  t.after(() => {
    close();
    rememberIdentity({ revision: null, session: null });
  });
  class TestImage {
    naturalWidth = 1;
    naturalHeight = 1;
    async decode() {}
  }
  const globals = { document: new EventTarget(), window: new EventTarget(), Image: TestImage };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() =>
      old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key),
    );
  }
  rememberIdentity({ revision: 'local', session: null });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/hh-theme-archive/preferences') writes.push(unzipSync(options.body));
    const response = await intercept(url);
    if (response) return response;
    return http(gateway.url + url.replace('/hh-theme-archive/', '/v1/themes/archive/'), {
      ...options,
      headers: { ...options.headers, authorization },
    });
  });
  stop = connectThemes({
    client,
    subscribeThemeChanges: () => () => {},
    runtimeConnection: { subscribe: () => () => {} },
  });
  await refreshThemes();
  const edit = (mainChatCardColor) => {
    const skin = current();
    return personalize({
      ...skin,
      source: skin.source ?? skin,
      theme: { ...skin.theme, appearance: { accent: 'theme', mainChatCardColor } },
    });
  };
  return {
    a,
    b,
    client,
    apply,
    selectTheme,
    refreshThemes,
    current,
    edit,
    close,
    writes,
    personalize,
    themes,
    ctx,
  };
}

test('a slow selection cannot override a newer choice or outlive the picker', async (t) => {
  const loading = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const { b, selectTheme, current, themes, ctx } = await desktopFixture(t, async (url) => {
    if (url.endsWith('/alternate/preferences')) {
      loading.resolve();
      await resume.promise;
    }
  });
  const newer = await themes.importArchive(ctx, archive({ ...manifest, id: 'newer' }), null);
  const applied = [];
  themes.subscribe(ctx, () => applied.push('change'));
  const slow = selectTheme(b);
  await loading.promise;
  await selectTheme(newer);
  resume.resolve();
  await slow;
  assert.equal(current().theme.id, 'newer');
  assert.equal(applied.length, 1);
  const { cancelPendingSelection } = await import(
    '../../apps/desktop/dist/renderer/app/themes/desktop-theme.js'
  );
  const leaving = selectTheme(b);
  cancelPendingSelection();
  await leaving;
  assert.equal((await themes.catalog(ctx)).currentId, 'newer');
});

test('a wallpaper edit preserves another window’s color and refresh reads it back', async (t) => {
  const { customWallpaper } = await import(
    '../../apps/desktop/dist/renderer/app/themes/catalog.js'
  );
  const { a, themes, ctx, current, personalize, edit, refreshThemes } = await desktopFixture(t);
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  await personalize(customWallpaper(current(), 'light', new Blob([gif], { type: 'image/gif' })));
  await edit('#AABB29');
  const read = async () =>
    JSON.parse(
      Buffer.from(
        unzipSync(await themes.preferences(ctx, a.manifest.id, a.contentDigest))[
          'preferences.json'
        ],
      ),
    );
  const other = await read();
  other.colors.mainChatCardColor = '#777777';
  other.light.opacity = 0.7;
  other.colors.accent = 'green';
  await themes.savePreferences(
    ctx,
    zipSync({ 'preferences.json': Buffer.from(JSON.stringify(other)) }),
  );
  const skin = current();
  const chat = { ...skin.theme.light.backgrounds.chat, blur: 1 };
  await personalize({ ...skin, theme: { ...skin.theme, light: { backgrounds: { chat } } } });
  other.light.blur = 1;
  assert.deepEqual(await read(), other);
  await edit('#334455');
  other.colors.mainChatCardColor = '#334455';
  assert.deepEqual(await read(), other);
  await refreshThemes();
  assert.deepEqual(current().theme.appearance, other.colors);
  assert.equal(current().theme.light.backgrounds.chat.opacity, 0.7);
  await personalize(current().source);
  assert.equal((await themes.preferences(ctx, a.manifest.id, a.contentDigest)).length, 0);
});

test('first slider edits merge on the original wallpaper and respect a later removal', async (t) => {
  const { saveOverrides } = await import('../../apps/desktop/dist/renderer/app/themes/catalog.js');
  const { withWallpaper } = await import('../../apps/desktop/dist/renderer/app/themes/theme.js');
  const { themes, ctx, selectTheme, current, personalize, refreshThemes } = await desktopFixture(t);
  const layer = { image: 'assets/wall.gif', opacity: 0.94 };
  const theme = {
    ...manifest,
    id: 'wallpaper',
    light: { backgrounds: { chat: layer } },
    dark: { backgrounds: { window: layer } },
  };
  const bytes = zipSync({
    'theme.json': Buffer.from(JSON.stringify(theme)),
    [layer.image]: Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
  });
  await selectTheme(await themes.importArchive(ctx, bytes, null));
  for (const mode of ['light', 'dark']) {
    const original = current();
    const edit = (chat) => ({
      ...original,
      source: original.source ?? original,
      theme: withWallpaper(original.theme, mode, chat),
    });
    await saveOverrides(edit({ ...layer, opacity: 0.93 }), 'local', original);
    await personalize(edit({ ...layer, blur: 1 }));
    await refreshThemes();
    assert.deepEqual(current().theme[mode].backgrounds.chat, { ...layer, opacity: 0.93, blur: 1 });

    const saved = current();
    await saveOverrides(
      { ...saved, theme: withWallpaper(saved.theme, mode, null) },
      'local',
      saved,
    );
    await personalize({
      ...saved,
      theme: withWallpaper(saved.theme, mode, { ...saved.theme[mode].backgrounds.chat, blur: 2 }),
    });
    await refreshThemes();
    assert.equal(current().theme[mode].backgrounds.chat, null);
  }
});

test('a stale blur edit uses the replacement wallpaper without uploading the old file', async (t) => {
  const { customWallpaper, saveOverrides } = await import(
    '../../apps/desktop/dist/renderer/app/themes/catalog.js'
  );
  const { withWallpaper } = await import('../../apps/desktop/dist/renderer/app/themes/theme.js');
  const { current, personalize, refreshThemes, writes } = await desktopFixture(t);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  await personalize(customWallpaper(current(), 'light', new Blob([png], { type: 'image/png' })));
  const stale = current();
  const replacement = customWallpaper(stale, 'light', new Blob([gif], { type: 'image/gif' }));
  await saveOverrides(replacement, 'local', stale);
  await personalize({
    ...stale,
    theme: withWallpaper(stale.theme, 'light', { ...stale.theme.light.backgrounds.chat, blur: 1 }),
  });
  assert.deepEqual(Object.keys(writes.at(-1)), ['preferences.json']);
  await refreshThemes();
  const chat = current().theme.light.backgrounds.chat;
  assert.deepEqual(chat, { ...replacement.theme.light.backgrounds.chat, blur: 1 });
  assert.deepEqual(Buffer.from(await current().files[chat.image].arrayBuffer()), gif);
});

test('selection checks the target before applying and reuses the decoded theme', async (t) => {
  let reads = 0;
  const { a, b, client, current, selectTheme } = await desktopFixture(t, (url) => {
    if (url.endsWith('/alternate/preferences') && ++reads === 1)
      return Response.json({ error: 'gateway_timeout' }, { status: 503 });
  });
  assert.equal((await client.themes(true)).items.length, 1);
  assert.equal((await client.themes()).items.length, 2);
  await assert.rejects(selectTheme(b), /gateway_timeout/);
  assert.equal(current().theme.id, a.manifest.id);
  assert.equal((await client.themes()).currentId, a.manifest.id);
  await selectTheme(b);
  assert.equal(reads, 2);
  assert.equal(current().theme.id, b.manifest.id);
  assert.equal((await client.themes()).currentId, b.manifest.id);
});

test('a switch back waits for edits made while another theme was loading', async (t) => {
  const loading = Promise.withResolvers(),
    loaded = Promise.withResolvers();
  const writing = Promise.withResolvers(),
    saved = Promise.withResolvers();
  const order = [];
  const { a, b, edit, apply, refreshThemes, selectTheme, current } = await desktopFixture(
    t,
    async (url) => {
      if (url.endsWith('/alternate/preferences')) {
        loading.resolve();
        await loaded.promise;
      } else if (url === '/hh-theme-archive/preferences') {
        writing.resolve();
        await saved.promise;
      } else if (url.endsWith('/test-theme/preferences')) order.push('read');
    },
  );
  order.length = 0;
  await apply(b);
  const switching = refreshThemes();
  await loading.promise;
  const pending = edit('#777777').then(() => order.push('saved'));
  loaded.resolve();
  await switching;
  assert.equal(current().theme.id, b.manifest.id);
  await writing.promise;
  const back = selectTheme(a);
  saved.resolve();
  await Promise.all([pending, back]);
  assert.deepEqual(order, ['saved', 'read']);
  assert.equal(current().theme.appearance.mainChatCardColor, '#777777');
});

test('disconnect does not discard an accepted color edit', async (t) => {
  const { a, edit, close, themes, ctx } = await desktopFixture(t);
  const pending = edit('#123456');
  close();
  await pending;
  const bytes = await themes.preferences(ctx, a.manifest.id, a.contentDigest);
  assert.equal(
    JSON.parse(Buffer.from(unzipSync(bytes)['preferences.json'])).colors.mainChatCardColor,
    '#123456',
  );
});

test('color changes reuse the previously saved wallpaper', async (t) => {
  const { customWallpaper } = await import(
    '../../apps/desktop/dist/renderer/app/themes/catalog.js'
  );
  const { personalize, current, writes, edit } = await desktopFixture(t);
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  await personalize(customWallpaper(current(), 'light', new Blob([gif], { type: 'image/gif' })));
  assert.equal(Object.keys(writes[0]).length, 2);
  await edit('#555529');
  assert.deepEqual(Object.keys(writes[1]), ['preferences.json']);
  assert.equal(current().theme.appearance.mainChatCardColor, '#555529');
});

test('desktop sends the original truncated ZIP for validation without changing selection', async (t) => {
  const { themes, ctx } = await desktopFixture(t);
  const { installSkin } = await import('../../apps/desktop/dist/renderer/app/themes/catalog.js');
  const { readPackage } = await import('../../apps/desktop/dist/renderer/app/themes/archive.js');
  const broken = archive({ ...manifest, id: 'broken' }).slice(0, -22);
  const file = new File([broken], 'broken.zip');
  await assert.rejects(
    async () => installSkin(file, await readPackage(file), 'local'),
    /invalid_request/,
  );
  const catalog = await themes.catalog(ctx);
  assert.equal(catalog.items.length, 2);
  assert.equal(catalog.currentId, manifest.id);
});
