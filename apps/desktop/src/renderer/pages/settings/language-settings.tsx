import { Icon } from '../../ui/components.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { transitionLanguage } from '../onboarding/setup-transition.js';
import { useState, type ReactNode } from 'react';
import {
  useDesktopLanguage,
  isDesktopLanguage,
  saveDesktopLanguage,
  t,
} from '../../i18n/locale.js';
import { SettingsFormRow } from './settings-form-row.js';
import { UiSelect } from '../../ui/ui-select.js';

const options = [
  { value: 'zh-CN', label: '简体中文', prefix: '🇨🇳' },
  { value: 'en', label: 'English', prefix: '🇺🇸' },
] as const;

export function LanguageSettings({
  login = false,
  disabled = false,
  children,
}: { login?: boolean; disabled?: boolean; children?: ReactNode } = {}) {
  const label = t('settings.language.label');
  const preferred = useDesktopLanguage();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function change(value: string) {
    if (disabled || !isDesktopLanguage(value) || busy || value === preferred) return;
    setBusy(true);
    setFailed(false);
    try {
      await saveDesktopLanguage(value, transitionLanguage);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const action = (
    <div className="language-settings-actions">
      <UiSelect
        label={label}
        accessibleLabel={
          login
            ? label + ' · ' + (options.find(({ value }) => value === preferred)?.label ?? preferred)
            : label
        }
        appearance="compact"
        triggerIcon={
          login ? (
            <Icon name="globe" />
          ) : (
            <span aria-hidden="true">
              {options.find((item) => item.value === preferred)?.prefix}
            </span>
          )
        }
        value={preferred}
        options={options}
        disabled={disabled || busy}
        onChange={(value) => void change(value)}
      />
    </div>
  );
  const notices = failed && (
    <FeedbackToast tone="danger">{t('settings.language.saveFailed')}</FeedbackToast>
  );

  return login ? (
    <section className="language-settings login-language-settings" aria-label={label}>
      {children}
      {action}
      {notices}
    </section>
  ) : (
    <SettingsFormRow className="language-settings" label={label} action={action}>
      {notices}
    </SettingsFormRow>
  );
}
