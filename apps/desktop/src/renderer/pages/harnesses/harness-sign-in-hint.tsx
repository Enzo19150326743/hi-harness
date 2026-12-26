import { t } from '../../i18n/locale.js';
import type { MessageKey } from '../../i18n/locale-messages.js';
import { CliCode } from '../../ui/cli-code.js';

export function HarnessSignInHint({
  visible,
  message,
  command,
  fallback,
}: {
  visible: boolean;
  message: MessageKey;
  command: string | undefined;
  fallback: string;
}) {
  if (!visible) return null;
  return (
    <>
      <p>{t(message)}</p>
      <CliCode>{command ?? fallback}</CliCode>
    </>
  );
}
