import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

const drivers = ['codex', 'pi', 'openclaw', 'opencode', 'dsh'];

export function checksFor(paths) {
  const checks = { core: false, macos: false, windows: false, docs: false, website: false };
  const selected = new Set();
  for (const path of paths) {
    const matches = (...patterns) => patterns.some((pattern) => posix.matchesGlob(path, pattern));
    if (
      matches(
        'docs/**',
        '.agentdocs/**',
        '*.md',
        '**/README{,.*}.md',
        'LICENSE',
        '.github/ISSUE_TEMPLATE/**',
        '.github/pull_request_template.md',
      )
    ) {
      checks.docs = true;
      continue;
    }
    if (path.startsWith('website/')) {
      checks.website = true;
      // The desktop locale parity test also reads the published demo.
      if (path === 'website/demo.json') checks.core = true;
      continue;
    }
    checks.core = true;
    if (
      matches(
        'package.json',
        'pnpm-*',
        'tsconfig*.json',
        '.npmrc',
        '.nvmrc',
        '.prettier*',
        '.github/{workflows,actions}/**',
        'scripts/dev/{ci-scope,workspaces,distribution}.mjs',
        'distribution.json',
        'distributions/public/{distribution,package}.json',
      )
    ) {
      return { core: true, macos: true, windows: true, docs: true, website: true, drivers };
    }

    for (const driver of drivers) {
      if (path.startsWith('packages/harness-driver-' + driver + '/')) selected.add(driver);
    }
    if (
      matches(
        'packages/{harness-adapter,contracts,plugin-sdk}/**',
        'scripts/build/harness-adapter.mjs',
        'scripts/dev/test-harness.sh',
        'distributions/public/harness.build.json',
        'apps/runtime-service/src/install/{environment,harness-tools}.ts',
      )
    ) {
      for (const driver of drivers) selected.add(driver);
    }
    if (matches('tests/harness/codex-*', 'apps/runtime-service/src/install/codex.ts'))
      selected.add('codex');
    if (path === 'tests/fixtures/pi-cli.mjs') selected.add('pi');

    const sharedDesktop = matches(
      'apps/desktop/*',
      'apps/desktop/{src,public,branding,tests}/**',
      'apps/desktop/dev/!(windows*)',
      'plugins/pets/**',
      'packages/{design-tokens,client-sdk,contracts,plugin-sdk,fs,prompts,observability,model-usage}/**',
      'scripts/build/{desktop,desktop-assets,copy-assets}.mjs',
      'scripts/dev/desktop-options.mjs',
      'distributions/public/{plugin-packages.json,config/desktop-*}',
    );
    if (
      sharedDesktop ||
      matches(
        '**/*.swift',
        'apps/desktop/native/**',
        'plugins/channels/macos-*/**',
        'scripts/{build,dev}/macos-*',
        'scripts/{build,dev}/{desktop-native,keychain-helper}.mjs',
        'tests/desktop/{native-*,plugin-webkit*,companion-shutdown*}',
      )
    )
      checks.macos = true;
    if (
      sharedDesktop ||
      matches(
        'apps/desktop/native-windows/**',
        'apps/desktop/dev/windows*',
        'plugins/channels/windows-*/**',
        'scripts/build/windows-*',
        'distributions/public/windows/**',
        'config/desktop-embedding-*.json',
        'scripts/build/{runtime,runtime-assets,plugin-catalog,audit-distribution,harness-adapter,memory-model,memory-tokenizer}.mjs',
        'apps/runtime-service/scripts/build-plugins.mjs',
        'distributions/public/{tsconfig.json,harness.build.json}',
        'tests/desktop/{windows-*,native-attachments.platform.test.mjs}',
      )
    )
      checks.windows = true;
  }
  return { ...checks, drivers: drivers.filter((name) => selected.has(name)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head = 'HEAD'] = process.argv.slice(2);
  if (!base) throw Error('Usage: node scripts/dev/ci-scope.mjs <base> [head]');
  const paths = /^0+$/.test(base)
    ? ['package.json']
    : execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, head, '--'], {
        encoding: 'utf8',
      })
        .split('\0')
        .filter(Boolean);
  for (const [key, value] of Object.entries(checksFor(paths))) {
    console.log(key + '=' + JSON.stringify(value));
  }
}
