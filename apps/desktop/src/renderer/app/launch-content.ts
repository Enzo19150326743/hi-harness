import { desktopBridge, windowsHost, windowsRequest } from '../host/desktop-bridge.js';
import { useEffect } from 'react';

export function useLaunchContent(ready: boolean, failed = false) {
  useEffect(() => {
    if (!ready) return;
    if ('identityTransition' in document.documentElement.dataset) {
      delete document.documentElement.dataset.identityTransition;
      try {
        sessionStorage.removeItem('hh.identity-transition');
      } catch {
        /* Optional motion. */
      }
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        document
          .getElementById('root')
          ?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900, easing: 'ease-in-out' });
      }
    }
    const bridge = desktopBridge();
    if (bridge) {
      // A transparent WebKit window can throttle frame callbacks.
      void bridge
        .postMessage({ method: failed ? 'launchContentFailed' : 'launchContentReady' })
        .catch(() => {});
      return;
    }
    if (!windowsHost()) return;
    // WebView2 can paint behind the cloaked window. Allow a paint between frames,
    // with a bounded fallback in case Windows throttles the background surface.
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(show);
    });
    const fallback = window.setTimeout(show, 750);
    function cancel() {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      window.clearTimeout(fallback);
    }
    function show() {
      cancel();
      void windowsRequest('launchContentReady').catch(() => {});
    }
    return cancel;
  }, [ready, failed]);
}
