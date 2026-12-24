import { Tooltip } from '@heroui/react/tooltip';
import { useEffect, useId, useLayoutEffect, useMemo, useState } from 'react';
import { UiTooltip } from './ui-tooltip.js';

function tooltipAnchor(target: EventTarget | null) {
  const anchor = target instanceof Element ? target.closest('[data-ui-tooltip]') : null;
  return anchor instanceof HTMLElement && anchor.dataset.uiTooltip?.trim() ? anchor : null;
}

export function UiTooltipLayer() {
  const [hint, setHint] = useState<{ target: HTMLElement; text: string } | null>(null);
  const id = useId();
  const target = hint?.target ?? null;
  const text = hint?.text;
  const anchor = useMemo(() => ({ current: target }), [target]);

  useLayoutEffect(() => {
    if (!target || !text) return;
    if (
      [
        target.getAttribute('aria-label'),
        target.getAttribute('aria-description'),
        target.textContent?.trim(),
      ].includes(text)
    )
      return;
    const descriptions = () =>
      target.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? [];
    target.setAttribute('aria-describedby', [...descriptions(), id].join(' '));
    return () => {
      const remaining = descriptions().filter((description) => description !== id);
      if (remaining.length) target.setAttribute('aria-describedby', remaining.join(' '));
      else target.removeAttribute('aria-describedby');
    };
  }, [id, target, text]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let currentTarget: HTMLElement | null = null;

    function dismiss() {
      clearTimeout(timer);
      currentTarget = null;
      setHint(null);
    }

    function show(target: HTMLElement, delay: number) {
      dismiss();
      currentTarget = target;
      const reveal = () => {
        const text = target.dataset.uiTooltip?.trim();
        if (target.isConnected && text) setHint({ target, text });
      };
      if (delay) timer = setTimeout(reveal, delay);
      else reveal();
    }

    function pointerOver(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return;
      const target = tooltipAnchor(event.target);
      if (target && target !== tooltipAnchor(event.relatedTarget)) show(target, 450);
    }

    function pointerOut(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || !currentTarget) return;
      if (
        event.target instanceof Node &&
        currentTarget.contains(event.target) &&
        tooltipAnchor(event.relatedTarget) !== currentTarget
      ) {
        dismiss();
      }
    }

    function focusIn(event: FocusEvent) {
      if (!(event.target instanceof Element) || !event.target.matches(':focus-visible')) return;
      const target = tooltipAnchor(event.target);
      if (target) show(target, 0);
    }

    function keyDown(event: KeyboardEvent) {
      // Keyboard toggles keep focus, but their previous action hint is no longer valid.
      const toggling =
        (event.key === 'Enter' || event.key === ' ') &&
        event.target === currentTarget &&
        currentTarget?.matches('button[aria-pressed]');
      if (event.key === 'Escape' || toggling) dismiss();
    }

    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    document.addEventListener('pointerover', pointerOver, options);
    document.addEventListener('pointerout', pointerOut, options);
    document.addEventListener('pointerdown', dismiss, options);
    document.addEventListener('focusin', focusIn, options);
    document.addEventListener('focusout', dismiss, options);
    document.addEventListener('keydown', keyDown, options);
    window.addEventListener('blur', dismiss, options);
    window.addEventListener('hashchange', dismiss, options);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  if (!hint || !hint.target.isConnected) return null;
  const dialog = hint.target.closest('dialog[open]');
  let placement: 'top' | 'bottom' | 'top left' | 'top right' | 'bottom left' | 'bottom right' =
    'top';
  if (dialog) {
    const bounds = dialog.getBoundingClientRect();
    const trigger = hint.target.getBoundingClientRect();
    const side = trigger.top - bounds.top < bounds.bottom - trigger.bottom ? 'bottom' : 'top';
    const center = (trigger.left + trigger.right) / 2;
    const edge = Math.min(140, bounds.width / 2);
    if (center - bounds.left < edge) placement = `${side} left`;
    else if (bounds.right - center < edge) placement = `${side} right`;
    else placement = side;
  }
  return (
    <Tooltip
      isOpen
      onOpenChange={(open) => {
        if (!open) setHint(null);
      }}
    >
      <Tooltip.Content
        className="hh-anchored-tooltip"
        triggerRef={anchor}
        {...(dialog && { UNSTABLE_portalContainer: dialog })}
        placement={placement}
        containerPadding={8}
        offset={5}
      >
        <UiTooltip as="div" id={id} wrap>
          {hint.text}
        </UiTooltip>
      </Tooltip.Content>
    </Tooltip>
  );
}
