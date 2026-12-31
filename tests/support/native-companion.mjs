import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

// GUI and headless tests link the same production components. Only the GUI test
// supplies a pet and a status icon. Sign after preparing the optional resources.
export async function buildNativeCompanion({
  directory,
  name,
  identifier,
  source,
  resources,
  signal,
}) {
  const app = join(directory, name + '.app');
  const binary = join(app, 'Contents/MacOS', name);
  await mkdir(join(app, 'Contents/MacOS'), { recursive: true });
  if (resources) await resources(join(app, 'Contents/Resources'));
  await writeFile(
    join(app, 'Contents/Info.plist'),
    '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>' +
      identifier +
      '</string><key>CFBundleExecutable</key><string>' +
      name +
      '</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
  );
  await exec(
    'xcrun',
    [
      'swiftc',
      '-target',
      process.arch === 'arm64' ? 'arm64-apple-macos14.0' : 'x86_64-apple-macos14.0',
      ...[
        'DesktopLanguage',
        'DesktopStorage',
        'DesktopEdition',
        'RuntimeLog',
        'CompanionState',
        'CompanionChat',
        'CompanionDelivery',
        'CompanionAttention',
        'CompanionUsage',
        'CompanionView',
        'CompanionSprite',
        'PetDefinition',
        'DesktopPets',
        'DesktopCompanion',
        'DesktopIdentity',
        'DesktopAccounts',
        'DesktopSync',
      ].map((file) => 'apps/desktop/native/' + file + '.swift'),
      source,
      '-o',
      binary,
    ],
    { signal },
  );
  await exec('codesign', ['--force', '--sign', '-', app], { signal });
  return binary;
}
