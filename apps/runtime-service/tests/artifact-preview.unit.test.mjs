import { artifactItems, previewArtifactFile } from '../dist/bootstrap/artifacts.js';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, symlink, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('only absolute paths and credential-free web links can represent a file', () => {
  const items = (ref) => artifactItems({ artifacts: [{ title: 'report', type: 'auto', ref }] });
  for (const ref of [
    '../report.md',
    'https://user:password@example.test/report.md',
    'file:///private/report.md',
  ]) {
    assert.throws(() => items(ref), { code: 'invalid_request' });
  }
  assert.equal(items('https://example.test/report.md')[0].url, 'https://example.test/report.md');
});

test('artifact preview refuses outside files, including a symlink through the authorized root', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, 'workspace');
  await mkdir(root);
  const outside = join(directory, 'private.md');
  await writeFile(outside, 'private content');
  const folder = join(root, 'linked');
  await symlink(directory, folder, process.platform === 'win32' ? 'junction' : 'dir');
  const link = join(folder, 'private.md');
  for (const path of [link, outside]) {
    const result = await previewArtifactFile(root, path);
    assert.equal(result.kind, 'unavailable');
    assert.doesNotMatch(JSON.stringify(result), /private content/);
  }
});

test('image preview returns the original bytes and matching MIME type', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const image = join(directory, 'report.png');
  await writeFile(image, Buffer.from([1, 2, 3]));
  assert.equal((await previewArtifactFile(directory, image)).reasonCode, 'unsupported_type');
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  await writeFile(image, Buffer.from(png, 'base64'));
  assert.deepEqual(await previewArtifactFile(directory, image), {
    kind: 'image',
    mimeType: 'image/png',
    base64: png,
  });
});

test('artifact preview resolves symlinked workspace root aliases while still blocking escape', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-preview-alias-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const actualRoot = join(directory, 'actual');
  await mkdir(actualRoot);
  const aliasRoot = join(directory, 'alias');
  await symlink(actualRoot, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir');
  const canonicalActual = await realpath(actualRoot);
  const inside = join(canonicalActual, 'sidechat-report.md');
  await writeFile(inside, '# Sidechat OK');
  assert.deepEqual(await previewArtifactFile(aliasRoot, inside), {
    kind: 'markdown',
    content: '# Sidechat OK',
  });
  const outside = join(directory, 'secret.md');
  await writeFile(outside, 'secret');
  assert.equal((await previewArtifactFile(aliasRoot, outside)).kind, 'unavailable');
});

test('local preview uses the last suffix, bounded UTF-8 and inert SVG source', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-policy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, content, expected] of [
    ['file.DMG', 'hi', 'unsupported_type'],
    ['file.txt.exe', 'hi', 'unsupported_type'],
    ['archive.zip', 'hi', 'unsupported_type'],
    ['code.Swift', 'let a = 1', 'text'],
    ['README.MD', '# hello', 'markdown'],
    ['diagram.svg', '<svg onload="x()"/>', 'text'],
    ['bad.txt', 'abc\0def', 'unsupported_type'],
    ['bad.log', Buffer.from([255]), 'invalid_utf8'],
    ['too.txt', 'x'.repeat(5 * 1024 * 1024 + 1), 'too_large'],
    ['limit.txt', 'x'.repeat(5 * 1024 * 1024), 'text'],
  ]) {
    const file = join(dir, name);
    await writeFile(file, content);
    const result = await previewArtifactFile(dir, file);
    assert.equal(result.reasonCode ?? result.kind, expected, name);
  }
});

test('image and WAV previews accept 20 MiB and reject one extra byte', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-media-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const limit = 20 * 1024 * 1024;
  for (const [name, kind] of [
    ['sample.png', 'image'],
    ['sample.wav', 'audio'],
  ]) {
    const file = join(dir, name);
    const data = Buffer.alloc(limit + 1);
    if (kind === 'image') {
      // Add a correctly sized ancillary chunk before IEND in a one-pixel PNG.
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      );
      const start = png.length - 12;
      png.copy(data, 0, 0, start);
      data.writeUInt32BE(limit - png.length - 12, start);
      data.write('npAD', start + 4);
      data.writeUInt32BE(crc32(data.subarray(start + 4, limit - 16)), limit - 16);
      png.copy(data, limit - 12, start);
    } else {
      data.write('RIFF');
      data.writeUInt32LE(limit - 8, 4);
      data.write('WAVEfmt ', 8);
      data.writeUInt32LE(16, 16);
      data.writeUInt16LE(1, 20);
      data.writeUInt16LE(1, 22);
      data.writeUInt32LE(16000, 24);
      data.writeUInt32LE(32000, 28);
      data.writeUInt16LE(2, 32);
      data.writeUInt16LE(16, 34);
      data.write('data', 36);
      data.writeUInt32LE(limit - 44, 40);
    }
    await writeFile(file, data.subarray(0, limit));
    assert.equal((await previewArtifactFile(dir, file)).kind, kind);
    await writeFile(file, data);
    assert.equal((await previewArtifactFile(dir, file)).reasonCode, 'too_large');
  }
});
