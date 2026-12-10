import { Button } from '@heroui/react/button';
import { t } from '../../i18n/locale.js';
import { FeedbackToast } from '../../ui/result-toast.js';

// These read routes have no resource ID. Gateway returns not_found when the
// connected Runtime does not publish the optional route.
export function isMissingMemorySettings(error: unknown): boolean {
  return error instanceof Error && error.message === 'not_found';
}

export function MemorySettingsLoadError({ message, retry }: { message: string; retry(): void }) {
  return (
    <div className="settings-inline-actions">
      <Button size="sm" variant="secondary" onPress={retry}>
        {t('settings.memorySettings.retryLoad')}
      </Button>
      <FeedbackToast tone="danger">{message}</FeedbackToast>
    </div>
  );
}
