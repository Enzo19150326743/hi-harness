import { useLayoutEffect, useRef, useState } from 'react';
import { desktopIdentity } from '../../../host/account-client.js';
import { desktopBridge, windowsHost, windowsRequest } from '../../../host/desktop-bridge.js';
import type { ChatFileSource } from '../../../host/native-channels.js';
import { t } from '../../../i18n/locale.js';
import { LoadingLabel } from '../../../ui/loading.js';

type Target = { url: string } | ({ path: string } & ChatFileSource);
type Status = 'loading' | 'ready' | 'failed';

// A native sibling sits above the application WebView. Hide it when the app
// displays a dialog/menu and discard it as soon as this tab leaves the tree.
export function NativePreview({ target, onHost }: { target: Target; onHost(host: string): void }) {
  const slot = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>('loading');
  useLayoutEffect(() => {
    const node = slot.current!;
    const native = desktopBridge();
    if (!native && !windowsHost()) return;
    const identity = desktopIdentity();
    const id = crypto.randomUUID();
    const windows = windowsHost();
    let active = true;
    let started = false;
    let last = '';
    let frame = 0;
    let timer = 0;
    function send(operation: string, payload: object = {}) {
      const input = { method: 'chatPreview', operation, previewId: id, identity, ...payload };
      return native
        ? native.postMessage(input)
        : windowsRequest('chatPreview', JSON.stringify(input));
    }
    function dispose() {
      if (!active) return;
      active = false;
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('pagehide', dispose);
      window.removeEventListener('hh-identity-changed', dispose);
      window.removeEventListener('hh-preview', receive);
      windows?.removeEventListener('message', receive);
      // An unloaded page has no bridge. The native navigation hook also disposes the view.
      if (started) void send('close').catch(() => undefined);
    }
    function fail() {
      if (!active) return;
      setStatus('failed');
      dispose();
    }
    function receive(event: Event) {
      const result =
        event.type === 'message' ? (event as MessageEvent).data : (event as CustomEvent).detail;
      if (!active || result?.previewId !== id) return;
      if (result.status === 'failed') return fail();
      if (result.status === 'ready') {
        window.clearTimeout(timer);
        setStatus('ready');
        if (typeof result.host === 'string' && result.host) onHost(result.host);
      }
    }
    const observedToasts = new WeakSet<HTMLElement>();
    function previewHeight(rect: DOMRect) {
      let bottom = rect.top + rect.height;
      // Body toasts are drawn behind the native sibling. Reserve their final
      // height even during the slide-in animation, only where they overlap.
      for (const region of document.querySelectorAll('body > [data-slot="toast-region"]')) {
        const box = region.getBoundingClientRect();
        if (box.right <= rect.left || box.left >= rect.left + rect.width) continue;
        let edge = box.top;
        for (const toast of region.querySelectorAll<HTMLElement>(
          '[data-slot="toast"][data-placement="bottom"]:not([data-hidden="true"])',
        )) {
          if (!observedToasts.has(toast)) {
            observedToasts.add(toast);
            resize.observe(toast);
          }
          edge -= toast.offsetHeight + 12;
          bottom = Math.min(bottom, edge);
        }
      }
      return Math.max(1, bottom - rect.top);
    }
    function layout() {
      if (!active) return;
      const rect = node.getBoundingClientRect();
      const hidden =
        rect.width < 1 ||
        rect.height < 1 ||
        Array.from(
          document.querySelectorAll(
            'dialog[open], [role="dialog"]:not([hidden]), [role="alertdialog"]:not([data-slot="toast"]), [role="menu"]:not([hidden]), [role="listbox"], [data-overlay-surface]',
          ),
        ).some((element) => element.getClientRects().length > 0);
      if (hidden && !started) return;
      const bounds = hidden
        ? null
        : {
            left: rect.left / innerWidth,
            top: rect.top / innerHeight,
            width: rect.width / innerWidth,
            height: previewHeight(rect) / innerHeight,
          };
      const key = JSON.stringify(bounds);
      if (last === key) return;
      last = key;
      if (started) {
        void send('layout', { bounds }).catch(fail);
      } else {
        started = true;
        timer = window.setTimeout(fail, 30000);
        void send('open', { ...target, bounds }).catch(fail);
      }
    }
    function schedule() {
      if (!frame && active)
        frame = requestAnimationFrame(() => {
          frame = 0;
          layout();
        });
    }
    function onScroll(event: Event) {
      if (event.target instanceof Node && event.target.contains(node)) schedule();
    }
    const resize = new ResizeObserver(layout);
    // Apply split changes and toast portal mounts immediately. WebKit can
    // throttle animation frames while the native sibling has focus.
    const mutations = new MutationObserver((records) => {
      if (
        records.some(
          ({ attributeName, target }) =>
            attributeName === 'data-expanded' ||
            attributeName === 'style' ||
            target === document.body ||
            (target instanceof Element && target.closest('[data-slot="toast-region"]')),
        )
      )
        layout();
      else schedule();
    });
    const main = node.closest('.app-main');
    if (main) mutations.observe(main, { attributes: true, attributeFilter: ['style'] });
    resize.observe(node);
    mutations.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['hidden', 'open', 'inert', 'aria-hidden', 'data-expanded'],
    });
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('pagehide', dispose);
    window.addEventListener('hh-identity-changed', dispose);
    window.addEventListener('hh-preview', receive);
    windows?.addEventListener('message', receive);
    layout();
    return dispose;
  }, [target, onHost]);
  const external = 'url' in target;
  return (
    <div className="native-preview" ref={slot} role="status">
      {!desktopBridge() && !windowsHost() ? (
        t('desktop.artifacts.external')
      ) : status === 'failed' ? (
        t(external ? 'desktop.artifacts.webFailed' : 'desktop.artifacts.documentFailed')
      ) : status === 'loading' ? (
        <LoadingLabel>{t('desktop.artifacts.loading')}</LoadingLabel>
      ) : null}
    </div>
  );
}
