import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import assetNames from './asset-names.json' with { type: 'json' };

const names = [assetNames.mac, assetNames.windows, assetNames.android];
const [output, ...files] = process.argv.slice(2);
assert(
  output && files.length === names.length,
  'Usage: node scripts/release/prepare-assets.mjs <new-folder> <mac-arm64.dmg> <windows-x64-test.exe> <android.apk>',
);

for (const [i, file] of files.entries()) {
  const info = await stat(file);
  assert(
    info.isFile() && info.size && extname(file).toLowerCase() === extname(names[i]),
    `Invalid input for ${names[i]}`,
  );
}

// A fresh directory avoids mixing assets from different releases.
await mkdir(output);
const sums = [];
for (const [i, name] of names.entries()) {
  const target = join(output, name);
  await copyFile(files[i], target);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(target)) hash.update(chunk);
  sums.push(`${hash.digest('hex')}  ${name}\n`);
}
await writeFile(join(output, 'SHA256SUMS.txt'), sums.join(''));
