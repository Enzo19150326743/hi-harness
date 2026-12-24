import { useRef, type MouseEvent, type PointerEvent } from 'react';

function hitsBackdrop({ target, currentTarget, clientX, clientY, pointerId }: PointerEvent) {
  if (target !== currentTarget) return false;
  if (currentTarget instanceof HTMLDialogElement) {
    // Native dialogs receive events for both ::backdrop and their own padding and borders.
    const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
    return clientX < left || clientX >= right || clientY < top || clientY >= bottom;
  }
  // Touch can implicitly capture the pointer on a custom backdrop.
  return (
    !currentTarget.hasPointerCapture(pointerId) ||
    currentTarget.ownerDocument.elementFromPoint(clientX, clientY) === currentTarget
  );
}

export function useBackdropDismiss(onDismiss: (() => void) | undefined) {
  // A click can target the common ancestor of a field and the backdrop after a drag.
  const gesture = useRef<number | 'released' | null>(null);
  return {
    onPointerDownCapture(event: PointerEvent) {
      gesture.current =
        event.button === 0 && event.isPrimary && hitsBackdrop(event) ? event.pointerId : null;
    },
    onPointerUpCapture(event: PointerEvent) {
      gesture.current =
        gesture.current === event.pointerId && hitsBackdrop(event) ? 'released' : null;
    },
    onPointerCancelCapture() {
      gesture.current = null;
    },
    onClick(event: MouseEvent) {
      const dismiss = gesture.current === 'released' && event.target === event.currentTarget;
      gesture.current = null;
      if (dismiss) onDismiss?.();
    },
  };
}
