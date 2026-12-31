import { useBackdropDismiss } from '../../ui/use-backdrop-dismiss.js';
import { OverlayClosingContext } from '../../ui/overlay-presence.js';
import { useContext, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@heroui/react/button';
import { IconButton } from '../../ui/components.js';
import { t } from '../../i18n/locale.js';
import './settings-form-dialog.css';

export function SettingsFormDialog({
  title,
  description,
  children,
  className,
  returnFocusTo,
  leadingAction,
  headerActions,
  footerActions,
  onClose,
  onSubmit,
  cancelLabel,
  submitLabel,
  submitDisabled = false,
  submitVariant,
  busy = false,
}: {
  title: string;
  description?: string | undefined;
  children: ReactNode;
  className?: string;
  returnFocusTo?: HTMLElement;
  headerActions?: ReactNode;
  onClose(): void;
} & (
  | {
      onSubmit(form: HTMLFormElement): void | Promise<void>;
      submitLabel: ReactNode;
      cancelLabel?: ReactNode;
      submitDisabled?: boolean;
      submitVariant?: 'danger';
      busy?: boolean;
      leadingAction?: ReactNode;
      footerActions?: never;
    }
  | {
      onSubmit?: never;
      submitLabel?: never;
      cancelLabel?: never;
      submitDisabled?: never;
      submitVariant?: never;
      busy?: never;
      leadingAction?: never;
      footerActions?: ReactNode;
    }
)) {
  const closing = useContext(OverlayClosingContext);
  const Layout = onSubmit ? 'form' : 'div';
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useBackdropDismiss(busy ? undefined : onClose);
  const titleId = useId();
  const descriptionId = useId();
  useLayoutEffect(() => {
    const element = dialog.current!;
    const previousFocus = document.activeElement;
    const trigger = returnFocusTo ?? previousFocus;
    element.showModal();
    const first = element.querySelector<HTMLElement>(
      '.settings-form-body :is(input:not([type="hidden"]), textarea, select, [role="combobox"]):not(:disabled):not([hidden])',
    );
    const initialFocus =
      first && !first.matches('select, [role="combobox"]') ? first : element.querySelector('h2');
    initialFocus?.focus({ preventScroll: true });
    return () => {
      element.close();
      // The same commit can re-enable the button that opened this form.
      queueMicrotask(() => {
        if (
          !element.open &&
          trigger instanceof HTMLElement &&
          trigger.isConnected &&
          (!returnFocusTo ||
            document.activeElement === document.body ||
            document.activeElement === previousFocus)
        )
          trigger.focus({ preventScroll: true });
      });
    };
  }, [returnFocusTo]);

  return createPortal(
    <dialog
      ref={dialog}
      data-overlay-closing={closing ? '' : undefined}
      inert={closing}
      className={['settings-form-dialog', className].filter(Boolean).join(' ')}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onClose();
      }}
      {...backdrop}
    >
      <Layout
        className="settings-form-layout"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (
            onSubmit &&
            !busy &&
            !submitDisabled &&
            event.currentTarget instanceof HTMLFormElement
          )
            void onSubmit(event.currentTarget);
        }}
      >
        <header className="settings-form-heading">
          <h2 id={titleId} tabIndex={-1}>
            {title}
          </h2>
          {headerActions}
          <IconButton
            icon="close"
            label={t('settings.form.close')}
            onClick={onClose}
            disabled={busy}
          />
        </header>
        <div className="settings-form-body">
          {description && (
            <p className="settings-form-description" id={descriptionId}>
              {description}
            </p>
          )}
          {children}
        </div>
        {onSubmit ? (
          <footer className="settings-form-actions">
            {leadingAction}
            <button className="pill" type="button" onClick={onClose} disabled={busy}>
              {cancelLabel ?? t('desktop.action.cancel')}
            </button>
            {submitVariant === 'danger' ? (
              <Button variant="danger" type="submit" isDisabled={busy || submitDisabled}>
                {submitLabel}
              </Button>
            ) : (
              <button className="pill primary" type="submit" disabled={busy || submitDisabled}>
                {submitLabel}
              </button>
            )}
          </footer>
        ) : (
          footerActions && <footer className="settings-form-actions">{footerActions}</footer>
        )}
      </Layout>
    </dialog>,
    document.body,
  );
}
