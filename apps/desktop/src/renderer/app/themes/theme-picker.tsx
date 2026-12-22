import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { commitInput } from '../../ui/commit-input.js';
import { Icon } from '../../ui/components.js';
import { useDesktopColorMode } from '../desktop-color-mode.js';
import { desktopLanguage, t } from '../../i18n/locale.js';
import {
  ThemeSizeError,
  themeColors,
  customWallpaper,
  installSkin,
  releaseImages,
  removeSkin,
  type Skin,
} from './catalog.js';
import {
  refreshThemes,
  previewWallpaper,
  changeTheme,
  selectTheme,
  cancelPendingSelection,
  useThemeCatalog,
  current,
  personalize,
  selected,
  useSelectedSkin,
} from './desktop-theme.js';
import { updateAppearance, useAppearance } from './preferences.js';
import { localizePluginDisplay } from '@hi-harness/plugin-sdk/browser';
import { chatWallpaper, singleMode, withWallpaper } from './theme.js';

import { desktopIdentity } from '../../host/account-client.js';
import { AppearanceSettings, AccentSettings } from '../../pages/settings/appearance-settings.js';
import {
  MainChatAppearanceSettings,
  type MainChatCardContentProps,
} from '../../pages/settings/main-chat-appearance.js';
export function ThemePicker({
  onCreate,
  ...card
}: { onCreate: () => void } & MainChatCardContentProps) {
  const identity = desktopIdentity();
  const mode = useDesktopColorMode();
  const { items, failed } = useThemeCatalog();
  const preference = useAppearance();
  const skin = useSelectedSkin();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirm] = useState<Skin['item']>();
  useEffect(() => setConfirm(undefined), [skin.item, items]);
  const alive = useRef(false);

  const { theme } = skin;
  const base = skin.source ?? skin;
  const colors = theme.appearance ?? themeColors;
  const layer = chatWallpaper(theme, mode);
  function save(next: Skin) {
    setConfirm(undefined);
    setError('');
    void personalize(next).catch(() => {
      if (alive.current) setError(t('skin.saveFailed'));
    });
  }
  function changeColors(change: Partial<typeof colors>) {
    save({ ...skin, source: base, theme: { ...theme, appearance: { ...colors, ...change } } });
  }
  function wallpaper(chat: typeof layer) {
    return {
      ...skin,
      theme: withWallpaper(theme, mode, chat),
      source: base,
    };
  }
  const hasWallpaper = layer && skin.files[layer.image];
  useEffect(() => {
    alive.current = true;
    setError('');
    return () => {
      alive.current = false;
      cancelPendingSelection();
      releaseImages([current(), selected()]);
    };
  }, [identity]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (error) {
      if (error instanceof ThemeSizeError) setError(t('skin.tooLarge', { excess: error.excess }));
      else if (error instanceof Error && error.message === 'invalid_request')
        setError(t('skin.invalidArchive'));
      else setError(t('skin.error'));
    } finally {
      setBusy(false);
    }
  }
  function upload(file: File, isWallpaper: boolean) {
    void run(async () => {
      const { validateImage, readPackage } = await import('./archive.js');
      if (isWallpaper) {
        const image = await validateImage(file);
        if (alive.current && current().item === skin.item) save(customWallpaper(skin, mode, image));
      } else {
        const skin = await readPackage(file);
        if (items.some((s) => s.manifest.id === skin.theme.id)) {
          setError(t('skin.duplicate'));
          return;
        }
        if (!alive.current) return;
        const installed = await installSkin(file, skin, identity);
        if (alive.current) await selectTheme(installed.item, installed);
      }
    });
  }
  function uninstall(item: (typeof items)[number]) {
    if (item.builtin) return;
    if (confirmation !== item) {
      setConfirm(item);
      return;
    }
    setConfirm(undefined);
    void run(async () => {
      await changeTheme(() => removeSkin(item, confirmation));
    });
  }
  return (
    <fieldset className="skin-picker" disabled={busy}>
      <div className="skin-actions skin-toolbar">
        <strong>{t('skin.title')}</strong>
        <button type="button" className="skin-create" onClick={onCreate}>
          <Icon name="wand" />
          {t('skin.create')}
        </button>
        <label>
          {t('skin.import')}
          <input
            type="file"
            accept=".zip,.json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) upload(file, false);
              e.target.value = '';
            }}
          />
        </label>
        <button
          type="button"
          disabled={!skin.item}
          onClick={() =>
            void run(async () => {
              await (await import('./archive.js')).downloadSkin(skin);
            })
          }
        >
          {t('skin.export')}
        </button>
      </div>
      {(failed || !items.length || !skin.item) && (
        <div className="skin-actions">
          <button type="button" onClick={() => void run(() => refreshThemes())}>
            {t('skin.retry')}
          </button>
        </div>
      )}
      <div className="skin-grid">
        {items.map((item) => {
          const entry = item.manifest;
          const variant = singleMode(entry) ?? mode;
          const preview = item.previewUrl;
          return (
            <div className="skin-entry" key={entry.id}>
              <button
                type="button"
                disabled={item.invalid}
                aria-pressed={entry.id === theme.id}
                onClick={() =>
                  void run(async () => {
                    if (
                      !failed &&
                      current().theme.id === entry.id &&
                      current().item?.contentDigest === item.contentDigest
                    ) {
                      return;
                    }
                    await selectTheme(item);
                  })
                }
              >
                <span
                  className="skin-thumb"
                  style={{
                    backgroundColor:
                      entry[variant]?.colors?.background ??
                      (variant === 'dark' ? '#23252a' : '#f2f2f2'),
                  }}
                >
                  {preview ? (
                    <img src={preview} alt="" loading="lazy" />
                  ) : (
                    <i
                      style={{
                        background:
                          entry[variant]?.colors?.accent ??
                          (variant === 'dark' ? '#8ab8ff' : '#3778e8'),
                      }}
                    />
                  )}
                </span>
                <span>{localizePluginDisplay(entry, desktopLanguage()).name}</span>
              </button>
              {item.invalid && <small>{t('skin.invalid')}</small>}
              {!item.builtin && (
                <button type="button" className="skin-remove" onClick={() => uninstall(item)}>
                  {t(confirmation === item ? 'skin.confirm' : 'skin.remove')}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {!singleMode(base.theme) && (
        <AppearanceSettings
          value={preference.mode}
          onChange={(mode) => {
            try {
              updateAppearance({ mode });
              setError('');
            } catch {
              setError(t('skin.saveFailed'));
            }
          }}
        />
      )}
      {skin.item && (
        <>
          <div className="skin-actions skin-personal">
            <strong>{t('skin.personal')}</strong>
            <button type="button" disabled={!skin.source} onClick={() => save(base)}>
              {t('skin.reset')}
            </button>
          </div>
          <AccentSettings
            accent={colors.accent === base.theme.appearance?.accent ? 'theme' : colors.accent}
            onChange={(accent) =>
              changeColors({
                accent: accent === 'theme' ? (base.theme.appearance?.accent ?? 'theme') : accent,
              })
            }
          />
          <MainChatAppearanceSettings
            key={theme.id}
            {...card}
            color={colors.mainChatCardColor}
            themeColor={base.theme.appearance?.mainChatCardColor ?? 'default'}
            onChange={(mainChatCardColor) => changeColors({ mainChatCardColor })}
          />
          <div className="skin-sample">
            <span className="bubble user">{t('skin.question')}</span>
            <span className="bubble assistant">{t('skin.answer')}</span>
          </div>
          <div className="skin-actions">
            <strong>{t('skin.wallpaper')}</strong>
            <button
              type="button"
              onClick={() => save(wallpaper(base.theme[mode]?.backgrounds?.chat))}
            >
              {t('skin.follow')}
            </button>
            <label>
              {t('skin.custom')}
              <input
                type="file"
                accept="image/png,image/webp,image/jpeg,image/gif"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) upload(file, true);
                  e.target.value = '';
                }}
              />
            </label>
            {hasWallpaper && (
              <button type="button" onClick={() => save(wallpaper(null))}>
                {t('skin.clear')}
              </button>
            )}
          </div>
          {hasWallpaper && layer && (
            <div className="skin-sliders" key={JSON.stringify([theme.id, mode, layer.image])}>
              <WallpaperSlider
                property="opacity"
                value={Math.round((layer.opacity ?? 0.35) * 100)}
                commit={(opacity) => save(wallpaper({ ...layer, opacity: opacity / 100 }))}
              />
              <WallpaperSlider
                property="blur"
                value={layer.blur ?? 0}
                commit={(blur) => save(wallpaper({ ...layer, blur }))}
              />
            </div>
          )}
          <div className="skin-actions">
            {base.theme.decorations && (
              <label>
                <input
                  type="checkbox"
                  checked={!!theme.decorations}
                  onChange={(e) =>
                    save({
                      ...skin,
                      source: base,
                      theme: {
                        ...theme,
                        decorations: e.target.checked ? base.theme.decorations : undefined,
                      },
                    })
                  }
                />
                {t('skin.decoration')}
              </label>
            )}
          </div>
          {theme.recommendations?.pet && (
            <small>{t('skin.recommended', { pet: theme.recommendations.pet })}</small>
          )}
        </>
      )}
      {(error || failed) && <div role="alert">{error || t('skin.error')}</div>}
    </fieldset>
  );
}

// Native change commits once. React onChange fires on every range input.
function WallpaperSlider({
  property,
  value,
  commit,
}: {
  property: 'opacity' | 'blur';
  value: number;
  commit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number>();
  const opacity = property === 'opacity';
  const previewing = useRef<Skin | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      if (previewing.current === selected()) previewWallpaper(property, value);
    },
    [property, value],
  );
  return (
    <label>
      {opacity ? t('skin.opacity') : t('skin.blur')}
      <input
        ref={commitInput((field) => {
          previewing.current = undefined;
          setDraft(undefined);
          commit(field.valueAsNumber);
        })}
        type="range"
        min={0}
        max={opacity ? 100 : 20}
        value={draft ?? value}
        onInput={(e) => {
          const next = e.currentTarget.valueAsNumber;
          setDraft(next);
          previewing.current = selected();
          previewWallpaper(property, next);
        }}
      />
      {draft ?? value}
      {opacity ? '%' : 'px'}
    </label>
  );
}
