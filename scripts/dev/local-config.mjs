import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { distribution } from './distribution.mjs';
import { root } from './workspaces.mjs';

async function optionalText(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function createConfig(file, value) {
  const directory = await mkdtemp(join(dirname(file), '.local-config-'));
  const staged = join(directory, 'config.json');
  try {
    await writeFile(staged, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    // Publish the complete file without replacing a configuration another process created.
    try {
      await link(staged, file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Prepare a source checkout once. Explicit deployment configs remain authoritative.
export async function prepareLocalConfig() {
  if (process.platform !== 'darwin') return;
  const dotenv = parseEnv(
    (await optionalText(resolve(root, process.env.HH_ENV_FILE ?? '.env'))) ?? '',
  );
  const setting = (name) => process.env[name] ?? dotenv[name];
  if (setting('HH_CONFIG')) return;
  const configFile = join(root, 'hh.json');
  const existing = await optionalText(configFile);
  const ingestionPath = '.runtime/local-ingestion.json';
  if (existing !== undefined && JSON.parse(existing).ingestionConfigPath !== ingestionPath) return;
  if (existing === undefined && (setting('HH_INGESTION_CONFIG') || setting('HH_RUNTIME_CONFIG')))
    return;

  const directory = join(root, '.runtime');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const dingtalk = { directory: 'desktop-dev/dingtalk' };
  if (existing !== undefined) {
    const path = join(root, ingestionPath);
    const saved = await optionalText(path);
    if (saved !== undefined) {
      const config = JSON.parse(saved);
      if (config.dingtalk === undefined) {
        await writeFile(path, JSON.stringify({ ...config, dingtalk }, null, 2) + '\n', {
          mode: 0o600,
        });
      }
    }
    return;
  }
  const ingestion = {
    captureOnly: true,
    dingtalk,
    macos: { connectionId: 'macos-local', deviceId: 'local-mac' },
    ...distribution.developmentIngestion,
  };
  await createConfig(join(root, ingestionPath), ingestion);
  await createConfig(configFile, {
    version: 1,
    storage: { dataRoot: '.data' },
    ingestionConfigPath: ingestionPath,
  });
  console.info('[hi harness] 已准备本地配置；在桌面连接页查看并授权本版本支持的来源。');
}
