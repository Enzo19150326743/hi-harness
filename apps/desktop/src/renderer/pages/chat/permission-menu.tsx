import { OverlayPresence } from '../../ui/overlay-presence.js';
import { t } from '../../i18n/locale.js';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { Icon, type IconName } from '../../ui/components.js';

export function PermissionMenu({
  label,
  icon,
  danger,
  busy,
  disabled,
  onOpen,
  children,
}: {
  label: string;
  icon: IconName;
  danger: boolean;
  busy: boolean;
  disabled: boolean;
  onOpen(): void;
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const focusTimer = requestAnimationFrame(() => {
      const checked = menu.current?.querySelector<HTMLButtonElement>(
        '.permission-list [role="menuitemradio"][aria-checked="true"]:enabled, .permission-list [role="menuitemradio"]:enabled',
      );
      checked?.focus({ preventScroll: true });
    });
    const dismiss = (event: PointerEvent | KeyboardEvent) => {
      if (event.type === 'keydown') {
        if ((event as KeyboardEvent).key !== 'Escape') return;
        menu.current?.querySelector('button')?.focus();
      } else if (menu.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', dismiss);
    return () => {
      cancelAnimationFrame(focusTimer);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', dismiss);
    };
  }, [open]);
  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:enabled'),
    ];
    if (!items.length) return;
    const current = items.indexOf(event.target as HTMLButtonElement);
    const next =
      event.key === 'ArrowDown'
        ? (current + 1) % items.length
        : event.key === 'ArrowUp'
          ? (current - 1 + items.length) % items.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next]?.focus();
  }
  return (
    <div className="permission-menu" ref={menu}>
      <button
        type="button"
        className={`permission-trigger icon-button${danger ? ' danger' : ''}${busy ? ' switching' : ''}`}
        aria-label={label}
        data-ui-tooltip={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={busy}
        disabled={disabled || busy}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        <Icon name={icon} />
      </button>
      <OverlayPresence>
        {open && (
          <div
            data-overlay-surface
            className="permission-list"
            role="menu"
            aria-label={t('desktop.permissionMenu.select')}
            onKeyDown={onMenuKeyDown}
          >
            {children(() => setOpen(false))}
          </div>
        )}
      </OverlayPresence>
    </div>
  );
}
