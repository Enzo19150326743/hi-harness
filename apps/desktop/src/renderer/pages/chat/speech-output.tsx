import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n/locale.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { speechRequest, useSpeechCapabilities } from './speech-client.js';
import { audioBytes } from './speech-capture.js';
import { Icon } from '../../ui/components.js';
export function speechSegments(text: string) {
  const segments: string[] = [];
  for (let rest = text.trim(); rest; ) {
    let end = Math.min(1000, rest.length);
    if (end < rest.length) {
      const boundary = Math.max(
        rest.lastIndexOf('。', end),
        rest.lastIndexOf('\n', end),
        rest.lastIndexOf('. ', end),
      );
      if (boundary > end / 2) end = boundary + 1;
      if (/[\uD800-\uDBFF]/.test(rest[end - 1] ?? '')) end--;
    }
    const part = rest.slice(0, end).trim();
    if (part) segments.push(part);
    rest = rest.slice(end).trimStart();
  }
  return segments;
}
type Playback = {
  cancelled: boolean;
  id?: string | undefined;
  audio?: HTMLAudioElement | undefined;
  url?: string | undefined;
  release?: (() => void) | undefined;
};
export function SpeechOutput({ text, getText }: { text: string; getText?: () => string }) {
  const { tts } = useSpeechCapabilities();
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [error, setError] = useState('');
  const operation = useRef<Playback | undefined>(undefined);
  function stop() {
    const op = operation.current;
    if (!op) return;
    op.cancelled = true;
    operation.current = undefined;
    op.audio?.pause();
    op.release?.();
    if (op.url) URL.revokeObjectURL(op.url);
    if (op.id) void speechRequest('openai-tts', '/speech/cancel', { id: op.id }).catch(() => {});
    setState('idle');
  }
  useEffect(() => {
    const other = (event: Event) => {
      if ((event as CustomEvent).detail !== operation.current) stop();
    };
    const close = () => stop();
    const hidden = () => {
      if (document.hidden) stop();
    };
    window.addEventListener('hh-speech-output-start', other);
    window.addEventListener('hh-speech-settings-changed', close);
    window.addEventListener('hh-identity-changed', close);
    window.addEventListener('pagehide', close);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      stop();
      window.removeEventListener('hh-speech-output-start', other);
      window.removeEventListener('hh-speech-settings-changed', close);
      window.removeEventListener('hh-identity-changed', close);
      window.removeEventListener('pagehide', close);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  useEffect(() => {
    if (!tts) stop();
  }, [tts]);
  async function play() {
    if (operation.current) {
      stop();
      return;
    }
    setError('');
    const op: Playback = { cancelled: false };
    operation.current = op;
    window.dispatchEvent(new CustomEvent('hh-speech-output-start', { detail: op }));
    try {
      for (const part of speechSegments(getText?.() ?? text)) {
        if (op.cancelled) return;
        setState('loading');
        op.id = crypto.randomUUID();
        await speechRequest('openai-tts', '/speech/start', { id: op.id, text: part });
        if (op.cancelled) {
          await speechRequest('openai-tts', '/speech/cancel', { id: op.id });
          return;
        }
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let offset = 0;
        while (true) {
          const result = await speechRequest<{ audio: string; next: number; done: boolean }>(
            'openai-tts',
            '/speech/read',
            { id: op.id, offset },
          );
          if (op.cancelled) return;
          chunks.push(new Uint8Array(audioBytes(result.audio)));
          offset = result.next;
          if (result.done) break;
        }
        op.id = undefined;
        op.url = URL.createObjectURL(new Blob(chunks, { type: 'audio/wav' }));
        op.audio = new Audio(op.url);
        setState('playing');
        await new Promise<void>((resolve, reject) => {
          op.release = resolve;
          op.audio!.onended = resolve as () => void;
          op.audio!.onerror = () => reject(new Error('audio_playback_failed'));
          void op.audio!.play().catch(reject);
        });
        URL.revokeObjectURL(op.url);
        op.url = undefined;
        op.audio = undefined;
      }
      if (!op.cancelled) {
        operation.current = undefined;
        setState('idle');
      }
    } catch {
      if (!op.cancelled) {
        stop();
        setError(t('desktop.speech.readFailed'));
      }
    }
  }
  if (!tts || !text.trim()) return null;
  return (
    <>
      <button
        type="button"
        className="quote-icon-button"
        aria-label={t(state === 'idle' ? 'desktop.speech.read' : 'desktop.speech.stopReading')}
        data-ui-tooltip={t(
          state === 'idle'
            ? 'desktop.speech.read'
            : state === 'loading'
              ? 'desktop.speech.preparingAudio'
              : 'desktop.speech.stopReading',
        )}
        onClick={() => void play()}
      >
        {state === 'idle' ? (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <path d="M11 5 6 9H3v6h3l5 4V5Z" />
            <path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
          </svg>
        ) : (
          <Icon name="stop" />
        )}
      </button>
      {error && (
        <FeedbackToast tone="danger" blocking onDismiss={() => setError('')}>
          {error}
        </FeedbackToast>
      )}
    </>
  );
}
