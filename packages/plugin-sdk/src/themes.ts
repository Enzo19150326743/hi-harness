import { crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { z } from 'zod';
import {
  ApplicationError,
  themeImageType,
  defaultThemeId,
  type ThemeCatalogEvent,
  type ThemeCatalog,
  themeMaxImages,
  validThemeDimensions,
  themeSchema,
  themePreferencesSchema,
  themeResources,
  themeZipMaxBytes,
  type RequestContext,
  type ThemeCatalogItem,
  type ThemePluginManifest,
} from '@hi-harness/contracts';
import {
  inspectSafeImage,
  listDirectories,
  localFileRevision,
  readPackageAsset,
  readPrivateBytesFile,
  readLocalConfigText,
  updatePrivateTextFile,
  updatePrivateBytesFile,
} from '@hi-harness/fs';
import {
  assetDirectory,
  createArchiveCache,
  readAssetArchive,
  assetContentDigest,
} from './asset-packages.js';
import type { PluginRegistry } from './registry.js';

export const installedThemeSchema = z.strictObject({
  manifest: themeSchema,
  assets: z.string().regex(/^(?:\.\.\/node_modules\/(?:@[a-z0-9-]+\/)?|\.\/themes\/)[a-z0-9-]+$/),
  files: z
    .array(z.strictObject({ path: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }))
    .max(themeMaxImages),
  contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
type InstalledTheme = z.infer<typeof installedThemeSchema>;
function invalid(): never {
  throw new ApplicationError('invalid_request', 'Invalid theme package');
}
function conflict(): never {
  throw new ApplicationError('conflict', 'Theme changed or reserved');
}
function preview(bytes?: Uint8Array) {
  if (!bytes || bytes.length > 32768) return {};
  const type = themeImageType(bytes);
  return type
    ? { previewUrl: 'data:image/' + type + ';base64,' + Buffer.from(bytes).toString('base64') }
    : {};
}
function validateImage(bytes: Uint8Array) {
  const type = themeImageType(bytes);
  if (!type) invalid();
  const image = inspectSafeImage(bytes);
  if (!image || image.mime !== 'image/' + type || !validThemeDimensions(image.width, image.height))
    invalid();
  if (type === 'png') {
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pixels = false,
      end = false;
    for (let offset = 8; offset + 12 <= data.length; ) {
      const length = data.readUInt32BE(offset);
      const next = offset + 12 + length;
      if (
        next > data.length ||
        crc32(data.subarray(offset + 4, next - 4)) !== data.readUInt32BE(next - 4)
      )
        invalid();
      const tag = data.toString('ascii', offset + 4, offset + 8);
      if (offset === 8 && (tag !== 'IHDR' || length !== 13)) invalid();
      if (tag === 'IDAT' && length > 0) pixels = true;
      if (tag === 'IEND') {
        end = next === data.length && length === 0;
        break;
      }
      offset = next;
    }
    if (!pixels || !end) invalid();
  }
}
function describe(
  manifest: ThemePluginManifest,
  images: Record<string, Uint8Array>,
  builtin: boolean,
): ThemeCatalogItem {
  const files = Array.from(themeResources(manifest), (path) => {
    const bytes = images[path];
    if (!bytes) invalid();
    validateImage(bytes);
    return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  return {
    manifest,
    builtin,
    ...preview(manifest.preview ? images[manifest.preview] : undefined),
    contentDigest: assetContentDigest(manifest, files),
  };
}
export function themeManifestArchive(bytes: Uint8Array) {
  if (bytes.length > 65536) invalid();
  return zipSync({ 'theme.json': bytes });
}
const preferenceUpdate = themePreferencesSchema.extend({ base: themePreferencesSchema.optional() });
function readPreferences(bytes: Uint8Array, update = false) {
  const files = readAssetArchive(bytes, 'preferences');
  try {
    const schema = update ? preferenceUpdate : themePreferencesSchema;
    const settings: z.infer<typeof preferenceUpdate> = schema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['preferences.json'])),
    );
    return { files, settings };
  } catch {
    invalid();
  }
}
function savedPreferences(bytes: Uint8Array | undefined, id: string, digest: string) {
  if (!bytes?.length) return;
  try {
    const saved = readPreferences(bytes);
    if (saved.settings.id === id && saved.settings.contentDigest === digest) return saved;
  } catch {
    // A damaged override must not prevent loading or resetting the original theme.
  }
}
function mergeEdit<T extends object>(base: T, next: T, latest: T) {
  const merged = { ...latest };
  for (const key of Object.keys({ ...base, ...next }) as (keyof T)[])
    if (base[key] !== next[key]) merged[key] = next[key];
  return merged;
}
function inspect(bytes: Uint8Array) {
  const files = readAssetArchive(bytes, 'theme');
  try {
    const manifest = themeSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['theme.json'])),
    );
    if (Object.keys(files).length !== themeResources(manifest).size + 1) invalid();
    return describe(manifest, files, false);
  } catch {
    invalid();
  }
}
export function prepareInstalledThemes(entries: InstalledTheme[], directory: string) {
  const installed = new Map(entries.map((entry) => [entry.manifest.id, entry]));
  for (const { manifest, files, contentDigest, assets } of entries) {
    const paths = themeResources(manifest);
    if (
      (assets.startsWith('./') && assets !== './themes/' + manifest.id) ||
      paths.size !== files.length ||
      !files.every((file) => paths.delete(file.path)) ||
      assetContentDigest(manifest, files) !== contentDigest
    )
      invalid();
  }
  return {
    register(registry: PluginRegistry) {
      for (const { manifest } of entries)
        registry.register({
          manifest: { ...manifest, implementation: 'implemented' },
          installation: () => ({ state: 'loaded' }),
        });
    },
    port(registry: PluginRegistry) {
      if (installed.has(defaultThemeId) && registry.policy(defaultThemeId)?.enabled === false)
        throw new Error('Distribution default Theme cannot be disabled');
      const enabled = (id: string) => registry.policy(id)?.enabled !== false;
      return {
        reserved: (id: string) => installed.has(id),
        catalog: (previews = true) =>
          Promise.all(
            entries
              .filter((entry) => enabled(entry.manifest.id))
              .map(async ({ manifest, contentDigest, files, assets }) => {
                const item = { manifest, contentDigest, builtin: true };
                if (!previews || !manifest.preview) return item;
                const bytes = await readPackageAsset(
                  resolve(directory, assets),
                  manifest.preview,
                ).catch(() => undefined);
                if (
                  !bytes ||
                  createHash('sha256').update(bytes).digest('hex') !==
                    files.find((file) => file.path === manifest.preview)?.sha256
                )
                  return item;
                return { ...item, ...preview(bytes) };
              }),
          ),
        async exportArchive(id: string, digest: string) {
          const entry = installed.get(id);
          if (!entry || !enabled(id) || entry.contentDigest !== digest) conflict();
          const files: Record<string, Uint8Array> = {
            'theme.json': strToU8(JSON.stringify(entry.manifest)),
          };
          let size = files['theme.json']!.length;
          for (const { path } of entry.files) {
            const bytes = await readPackageAsset(resolve(directory, entry.assets), path);
            size += bytes.length;
            if (size > themeZipMaxBytes) invalid();
            files[path] = bytes;
          }
          if (describe(entry.manifest, files, true).contentDigest !== digest) invalid();
          const archive = zipSync(files, { level: 0 });
          if (archive.length > themeZipMaxBytes) invalid();
          return archive;
        },
      };
    },
  };
}
export type InstalledThemes = ReturnType<ReturnType<typeof prepareInstalledThemes>['port']>;
export type ThemeCatalogPort = ReturnType<typeof createManagedThemes>;
export function createManagedThemes(builtin: InstalledThemes, root: string) {
  const validId = /^[a-z][a-z0-9-]{0,63}$/;
  const directory = (ctx: RequestContext) => assetDirectory(root, ctx);
  const selection = (ctx: RequestContext) => join(directory(ctx), 'current.txt');
  function pathFor(ctx: RequestContext, id: string) {
    if (!validId.test(id)) invalid();
    if (builtin.reserved(id)) conflict();
    return join(directory(ctx), id, 'theme.zip');
  }
  // A removed built-in can leave its ID in current.txt. Check again under
  // the selection lock so a concurrent switch or install always wins.
  async function resetMissing(ctx: RequestContext, id: string) {
    await updatePrivateTextFile(
      selection(ctx),
      async (current) =>
        current === id && !(await installed(ctx, id))
          ? defaultThemeId
          : (current ?? defaultThemeId),
      128,
    );
  }
  async function resolveSelection(ctx: RequestContext, items: ThemeCatalogItem[], saved?: string) {
    if (!saved || !validId.test(saved)) return defaultThemeId;
    const item = items.find((entry) => entry.manifest.id === saved);
    if (!item && !builtin.reserved(saved)) await resetMissing(ctx, saved);
    return item && !item.invalid ? saved : defaultThemeId;
  }
  const listeners = new Map<(event: ThemeCatalogEvent) => void, string>();
  function changed(ctx: RequestContext) {
    const owner = directory(ctx);
    for (const [send, key] of listeners) {
      if (key !== owner) continue;
      try {
        send({ type: 'theme.catalog' });
      } catch {
        // A failing subscriber must not skip other listeners or reject a committed write.
      }
    }
  }
  // Invalid archives are still installed. Keep their exact byte digest for explicit removal.
  const { catalogCache, remember, archiveItem } = createArchiveCache<ThemeCatalogItem>(
    (bytes, path) => {
      const id = basename(dirname(path));
      try {
        const item = inspect(bytes);
        if (item.manifest.id !== id) invalid();
        return item;
      } catch {
        return {
          manifest: themeSchema.parse({
            id,
            name: id,
            version: '0.0.0',
            contractVersion: 1,
          }),
          builtin: false,
          invalid: true,
          contentDigest: createHash('sha256').update(bytes).digest('hex'),
        };
      }
    },
  );
  async function installed(ctx: RequestContext, id: string, cache = catalogCache) {
    const path = pathFor(ctx, id);
    const cached = cache.get(path);
    if (cached && cached.revision === (await localFileRevision(path))) return cached.item;
    const archive = await readPrivateBytesFile(path, themeZipMaxBytes);
    return archive && archiveItem(path, archive);
  }
  async function catalog(ctx: RequestContext, currentOnly = false): Promise<ThemeCatalog> {
    const saved = await readLocalConfigText(selection(ctx), { optional: true, maxBytes: 128 });
    let items: ThemeCatalogItem[] = await builtin.catalog(!currentOnly);
    // Preserve hits for this scan even when an earlier miss evicts a later entry.
    const cache = currentOnly ? catalogCache : new Map(catalogCache);
    const ids = currentOnly ? [saved] : await listDirectories(directory(ctx));
    for (const id of ids) {
      if (!id || !validId.test(id) || builtin.reserved(id)) continue;
      const item = await installed(ctx, id, cache);
      if (item) items.push(item);
    }
    if (currentOnly)
      items = items
        .filter((i) => i.manifest.id === saved || i.manifest.id === defaultThemeId)
        .map(({ previewUrl, ...item }) => item);
    return {
      items,
      currentId: await resolveSelection(ctx, items, saved),
    };
  }
  const preferencesPath = (ctx: RequestContext, id: string) =>
    join(directory(ctx), id, 'preferences.zip');
  async function checked(ctx: RequestContext, id: string, digest: string) {
    const item: ThemeCatalogItem | null | undefined = builtin.reserved(id)
      ? (await builtin.catalog(false)).find((i) => i.manifest.id === id)
      : await installed(ctx, id);
    if (!item || item.invalid || item.contentDigest !== digest) conflict();
    return item;
  }
  async function apply(ctx: RequestContext, id: string, digest: string, failedDigest?: string) {
    let updated = false;
    await updatePrivateTextFile(
      selection(ctx),
      async (current) => {
        // A late decoder failure must never undo a newer selection.
        if (failedDigest !== undefined) {
          if (id !== defaultThemeId || !current) conflict();
          await checked(ctx, current, failedDigest);
        }
        await checked(ctx, id, digest);
        updated = current !== id;
        return id;
      },
      128,
    );
    if (updated) changed(ctx);
  }
  return {
    catalog,
    apply,
    async preferences(ctx: RequestContext, id: string, digest: string) {
      if (!validId.test(id)) invalid();
      const archive = await readPrivateBytesFile(preferencesPath(ctx, id), themeZipMaxBytes);
      return archive && savedPreferences(archive.bytes, id, digest)
        ? archive.bytes
        : new Uint8Array();
    },
    async savePreferences(ctx: RequestContext, bytes: Uint8Array) {
      const { files, settings } = readPreferences(bytes, true);
      const { id, contentDigest, base, ...patch } = settings;
      await updatePrivateBytesFile(preferencesPath(ctx, id), themeZipMaxBytes, async (previous) => {
        const item = await checked(ctx, id, contentDigest);
        let saved = base ? savedPreferences(previous?.bytes, id, contentDigest) : undefined;
        if (base) {
          if (base.id !== id || base.contentDigest !== contentDigest) invalid();
          const latest = saved?.settings;
          const defaults =
            item.manifest.appearance ??
            ({ accent: 'theme', mainChatCardColor: 'default' } as const);
          const colors = mergeEdit(
            base.colors ?? defaults,
            patch.colors ?? defaults,
            latest?.colors ?? defaults,
          );
          patch.colors =
            colors.accent === defaults.accent &&
            colors.mainChatCardColor === defaults.mainChatCardColor
              ? undefined
              : colors;
          if (base.hideDecoration === patch.hideDecoration)
            patch.hideDecoration = latest?.hideDecoration;
          for (const mode of ['light', 'dark'] as const) {
            const layer = patch[mode];
            // An upload replaces the image even when the filename stays the same.
            if (layer && files[layer.image]) continue;
            const current = latest?.[mode];
            if (JSON.stringify(base[mode]) === JSON.stringify(layer)) {
              patch[mode] = current;
              continue;
            }
            if (!layer) continue;
            // Missing overrides inherit the theme. An explicit null hides the wallpaper.
            const backgrounds = item.manifest[mode]?.backgrounds;
            const original =
              backgrounds?.chat === undefined ? backgrounds?.window : backgrounds.chat;
            const before = base[mode] === undefined ? original : base[mode];
            if (before?.image !== layer.image) continue;
            // Apply slider changes to the latest image without reviving a removed one.
            const target = current === undefined ? original : current;
            patch[mode] = target ? mergeEdit(before, layer, target) : current;
          }
          files['preferences.json'] = strToU8(JSON.stringify({ id, contentDigest, ...patch }));
        }
        const original = themeResources(item.manifest);
        const needed = new Set<string>();
        for (const layer of [patch.light, patch.dark])
          if (layer && !original.has(layer.image)) needed.add(layer.image);
        // A partial upload can reuse only this account's saved images for the same package.
        if (Array.from(needed).some((path) => !files[path])) {
          if (!previous?.bytes.length) invalid();
          saved ??= readPreferences(previous.bytes);
          if (saved.settings.id !== id || saved.settings.contentDigest !== contentDigest)
            conflict();
          for (const path of needed) {
            if (!files[path] && saved.files[path]) files[path] = saved.files[path];
          }
        }
        if (base || saved) {
          bytes = zipSync(files, { level: 0 });
          if (bytes.length > themeZipMaxBytes) invalid();
        }
        if (Object.keys(files).length !== needed.size + 1) invalid();
        for (const path of needed) {
          const file = files[path];
          if (!file) invalid();
          try {
            validateImage(file);
          } catch {
            invalid();
          }
        }
        return Object.values(patch).some((value) => value !== undefined) ? bytes : new Uint8Array();
      });
    },
    subscribe(ctx: RequestContext, send: (event: ThemeCatalogEvent) => void) {
      listeners.set(send, directory(ctx));
      return () => {
        listeners.delete(send);
      };
    },
    async importArchive(ctx: RequestContext, bytes: Uint8Array, expected: string | null) {
      const item = inspect(bytes);
      const path = pathFor(ctx, item.manifest.id);
      // Main Chat may install a package before the desktop first lists themes.
      if (
        (await readLocalConfigText(selection(ctx), { optional: true, maxBytes: 128 })) ===
        item.manifest.id
      )
        await resetMissing(ctx, item.manifest.id);
      const revision = await updatePrivateBytesFile(path, themeZipMaxBytes, async (previous) => {
        const prior = previous && archiveItem(path, previous);
        if (prior?.invalid) conflict();
        const digest = prior?.contentDigest ?? null;
        if (digest === item.contentDigest) return undefined;
        if (digest !== expected) conflict();
        return bytes;
      });
      if (revision) {
        remember(path, revision, item);
        changed(ctx);
      }
      return item;
    },
    async exportArchive(ctx: RequestContext, id: string, digest: string) {
      if (builtin.reserved(id)) return builtin.exportArchive(id, digest);
      const path = pathFor(ctx, id);
      const archive = await readPrivateBytesFile(path, themeZipMaxBytes);
      const item = archive && archiveItem(path, archive);
      if (!archive || !item || item.invalid || item.contentDigest !== digest) conflict();
      return archive.bytes;
    },
    async remove(ctx: RequestContext, id: string, digest: string) {
      const path = pathFor(ctx, id);
      await updatePrivateTextFile(
        selection(ctx),
        async (current) => {
          // Serialize uninstall with pending preference writes, including a quick reinstall.
          await updatePrivateBytesFile(
            preferencesPath(ctx, id),
            themeZipMaxBytes,
            async (prefs) => {
              const revision = await updatePrivateBytesFile(
                path,
                themeZipMaxBytes,
                async (previous) => {
                  if (!previous || archiveItem(path, previous)?.contentDigest !== digest)
                    conflict();
                  return new Uint8Array();
                },
              );
              if (revision) remember(path, revision, null);
              return prefs?.bytes.length ? new Uint8Array() : undefined;
            },
          );
          return current && current !== id ? current : defaultThemeId;
        },
        128,
      );
      changed(ctx);
    },
  };
}
