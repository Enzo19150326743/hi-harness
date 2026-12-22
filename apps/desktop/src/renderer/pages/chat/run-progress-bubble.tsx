import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';

const debounceMs = 420;
const maxWaitMs = 900;

export function RunProgressBubble({ label, onOpen }: { label: string; onOpen?: () => void }) {
  const [shown, setShown] = useState(label);
  const pendingSince = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (label === shown) {
      pendingSince.current = undefined;
      return;
    }
    const now = performance.now();
    pendingSince.current ??= now;
    // Continuous tool activity should still surface a recent step.
    const wait = Math.min(debounceMs, Math.max(0, pendingSince.current + maxWaitMs - now));
    const timer = window.setTimeout(() => {
      pendingSince.current = undefined;
      setShown(label);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [label, shown]);

  const content = (
    <span className="processing-text" title={shown}>
      {shown}
    </span>
  );
  return (
    <div className="message-group assistant processing-message" role="status">
      {onOpen ? (
        <button
          type="button"
          className="processing-bubble"
          aria-haspopup="dialog"
          aria-label={shown + ' · ' + t('desktop.chat.viewTrace')}
          data-ui-tooltip={t('desktop.chat.viewTrace')}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            onOpen();
          }}
        >
          {content}
          <Icon name="chevron" />
        </button>
      ) : (
        content
      )}
    </div>
  );
}
