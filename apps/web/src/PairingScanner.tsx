import { useEffect, useRef, useState } from 'react';
import { isPairingLink } from '@hi-harness/secure-transport/client';
import { Icon, useCopy } from './ui/index';

type ScanState = 'starting' | 'ready' | 'invalid' | 'insecure' | 'denied' | 'unavailable';

export function PairingScanner({
  disabled,
  onPair,
}: {
  disabled: boolean;
  onPair: (uri: string) => void;
}) {
  const t = useCopy();
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<ScanState>('starting');

  function stop() {
    active.current?.abort();
    active.current = null;
  }

  function dismiss() {
    stop();
    dialog.current?.close();
  }

  useEffect(() => {
    const hide = () => {
      if (document.hidden) dismiss();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', dismiss);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', dismiss);
    };
  }, []);

  async function start() {
    if (active.current || disabled) return;
    const preview = video.current!;
    setState('starting');
    dialog.current!.showModal();
    if (!window.isSecureContext) return setState('insecure');
    if (!navigator.mediaDevices?.getUserMedia) return setState('unavailable');

    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    function fail(error: unknown) {
      if (signal.aborted) return;
      stop();
      setState(
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'denied'
          : 'unavailable',
      );
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });
      const release = () => stream.getTracks().forEach((track) => track.stop());
      // Permission may resolve after the dialog closed or a new scan started.
      if (signal.aborted) return release();
      let timer: number | undefined;
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          release();
          preview.srcObject = null;
        },
        { once: true },
      );
      stream.getVideoTracks()[0]?.addEventListener('ended', fail, { signal });
      preview.srcObject = stream;
      const [{ default: decode }] = await Promise.all([import('jsqr'), preview.play()]);
      if (signal.aborted) return;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return fail(null);
      setState('ready');

      const read = () => {
        if (signal.aborted) return;
        try {
          const { videoWidth: w, videoHeight: h } = preview;
          const side = Math.min(w, h);
          if (side && preview.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            const size = Math.min(side, 960);
            if (canvas.width !== size || canvas.height !== size)
              canvas.width = canvas.height = size;
            ctx.drawImage(preview, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
            const pixels = ctx.getImageData(0, 0, size, size);
            const uri = decode(pixels.data, size, size, {
              inversionAttempts: 'dontInvert',
            })?.data.trim();
            if (uri && isPairingLink(uri)) {
              dismiss();
              onPair(uri);
              return;
            }
            setState(uri ? 'invalid' : 'ready');
          }
          timer = window.setTimeout(read, 180);
        } catch (error) {
          fail(error);
        }
      };
      read();
    } catch (error) {
      fail(error);
    }
  }

  const messages = {
    starting: t('正在打开摄像头…', 'Opening camera…'),
    ready: t(
      '将桌面端的 Hub 或加密直连配对码完整放入框内。',
      'Fit the entire Hub or encrypted Direct pairing code inside the frame.',
    ),
    invalid: t(
      '请扫描配对码，不要扫描证书下载码或其他二维码。',
      'Scan a pairing code, not a certificate download or another QR code.',
    ),
    insecure: t(
      '请通过 HTTPS 打开此页面，或返回粘贴配对链接。',
      'Open this page over HTTPS or go back and paste a pairing link.',
    ),
    denied: t(
      '请在浏览器的网站设置中允许使用摄像头后重试，或返回粘贴配对链接。',
      'Allow camera access in your browser’s site settings and try again, or go back and paste a pairing link.',
    ),
    unavailable: t(
      '无法使用摄像头，请检查摄像头是否被占用，或返回粘贴配对链接。',
      'Camera unavailable. Check whether another app is using it or go back and paste a pairing link.',
    ),
  };
  const failed = state === 'insecure' || state === 'denied' || state === 'unavailable';
  const title = t('扫码配对', 'Scan QR code');
  return (
    <>
      <button
        className="primary scan-pair"
        type="button"
        onClick={start}
        disabled={disabled}
        aria-haspopup="dialog"
      >
        <Icon name="scan" size={18} />
        {title}
      </button>
      <dialog ref={dialog} className="scanner" aria-labelledby="scanner-title" onCancel={stop}>
        <h2 id="scanner-title">{title}</h2>
        <video
          ref={video}
          muted
          playsInline
          hidden={failed}
          aria-label={t('摄像头预览', 'Camera preview')}
        />
        <p role={failed ? 'alert' : 'status'}>{messages[state]}</p>
        <button type="button" onClick={dismiss}>
          {t('关闭', 'Close')}
        </button>
      </dialog>
    </>
  );
}
