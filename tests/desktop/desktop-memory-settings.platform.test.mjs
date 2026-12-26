import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { build } from 'esbuild';

const exec = promisify(execFile);
const chrome =
  process.env.CHROME_BIN ??
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : 'google-chrome');

test('Memory settings distinguish missing Runtime routes from read failures in both languages', (t) =>
  run(t, 'memory-settings'));
test('Archive edits the full profile and protects conflicting drafts in both languages', (t) =>
  run(t, 'profile-editor'));
async function run(t, entry) {
  const dir = await mkdtemp(join(tmpdir(), 'hh-memory-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await build({
    entryPoints: ['apps/desktop/dev/' + entry + '-acceptance.jsx'],
    bundle: true,
    format: 'esm',
    outfile: join(dir, 'check.js'),
    jsx: 'automatic',
    loader: { '.svg': 'dataurl', '.md': 'text' },
    define: {
      'process.env.NODE_ENV': '"development"',
      __HH_DEFAULT_PET__: await readFile('apps/desktop/public/hh-default-pet/pet.json', 'utf8'),
    },
  });
  const page = join(dir, 'index.html');
  await writeFile(
    page,
    `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="check.css"><div id="root"></div><pre id="failure"></pre>
<script>
onerror = message => { document.querySelector('#failure').textContent = message };
onunhandledrejection = event => { document.querySelector('#failure').textContent = String(event.reason) };
</script><script type="module" src="check.js"></script>`,
  );
  try {
    const { stdout } = await exec(
      chrome,
      [
        '--headless',
        '--disable-gpu',
        '--disable-background-networking',
        '--no-first-run',
        '--allow-file-access-from-files',
        '--user-data-dir=' + join(dir, 'profile'),
        '--virtual-time-budget=12000',
        '--dump-dom',
        pathToFileURL(page).href,
      ],
      { timeout: 60000 },
    );
    assert.match(stdout, /data-verification="passed"/);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    t.skip('Chrome is unavailable');
  }
}
