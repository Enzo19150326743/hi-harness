import { useEffect, useRef, useState, type PointerEvent } from 'react';

export function useModelPreview() {
  const [key, setKey] = useState<string>();
  const origin = useRef<{ x: number; y: number; key: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function cancel() {
    clearTimeout(timer.current);
    origin.current = null;
  }
  useEffect(() => cancel, []);
  function show(next?: string) {
    clearTimeout(timer.current);
    if (origin.current?.key !== next) origin.current = null;
    setKey(next);
  }
  function point(event: PointerEvent, next: string) {
    if (event.pointerType === 'touch') return;
    const { clientX: x, clientY: y } = event;
    clearTimeout(timer.current);
    const previous = origin.current;
    const apply = () => {
      origin.current = { x, y, key: next };
      setKey(next);
    };
    // Delay crossing rows only when the projected pointer path intersects the inspector.
    if (previous && previous.key !== next && x > previous.x + 2) {
      const bounds = event.currentTarget
        .closest('.model-picker-body')
        ?.querySelector('.model-picker-levels')
        ?.getBoundingClientRect();
      if (bounds && x < bounds.left) {
        const projected =
          previous.y + ((y - previous.y) * (bounds.left - previous.x)) / (x - previous.x);
        if (projected >= bounds.top - 12 && projected <= bounds.bottom + 12) {
          timer.current = setTimeout(apply, 210);
          return;
        }
      }
    }
    apply();
  }
  return { key, show, point, cancel };
}
