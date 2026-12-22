import type { RuntimeModelSelection } from '@hi-harness/contracts';
import { Icon } from '../../ui/components.js';
import { t } from '../../i18n/locale.js';
import { modelSelectionKey } from './model-catalog.js';
import type { resolvePickerLevels } from './model-picker-groups.js';

export function ModelPickerLevels({
  name,
  levels,
  choose,
  busy,
}: {
  name: string;
  busy: boolean;
  levels: ReturnType<typeof resolvePickerLevels>;
  choose(model: RuntimeModelSelection): void;
}) {
  return (
    <div
      className="model-picker-levels"
      data-column="levels"
      role="group"
      aria-label={t('desktop.modelPicker.levels')}
    >
      <div className="model-picker-heading">{t('desktop.modelPicker.levels')}</div>
      {levels.length ? (
        <div className="model-picker-options">
          {levels.map((level) => (
            <button
              type="button"
              key={modelSelectionKey(level.model)}
              className="model-picker-level"
              disabled={level.disabled}
              aria-disabled={busy || level.disabled}
              aria-pressed={level.selected}
              data-ui-tooltip={level.disabled && level.tooltip ? level.tooltip : undefined}
              onClick={() => choose(level.model)}
            >
              <span>{level.label}</span>
              {(level.disabled || level.detail) && (
                <small>
                  {level.disabled ? level.tooltip || t('desktop.chat.unavailable') : level.detail}
                </small>
              )}
              {level.selected && <Icon name="check" />}
            </button>
          ))}
        </div>
      ) : (
        name && (
          <div className="model-picker-fixed">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              stroke="currentColor"
              fill="none"
              strokeWidth="1"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M8 12h8" strokeWidth="1.5" />
            </svg>
            <b>{t('desktop.modelPicker.fixed')}</b>
            <span>{t('desktop.modelPicker.fixedHint')}</span>
          </div>
        )
      )}
    </div>
  );
}
