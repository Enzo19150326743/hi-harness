import { flushSync } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { desktopLanguage, t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';
import { UiSelect } from '../../ui/ui-select.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { speechRequest, useSpeechCapabilities } from './speech-client.js';
import { audioBase64, startSpeechCapture, type SpeechCapture } from './speech-capture.js';
import './speech.css';
type CaptureOperation = {
  abort: AbortController;
  cancelled: boolean;
  finishing: boolean;
  id?: string;
  capture?: SpeechCapture;
  timer?: ReturnType<typeof setTimeout>;
  original: string;
  sequence: number;
  chain: Promise<void>;
  mode: 'dictation' | 'realtime';
};
export function SpeechInput({
  disabled,
  hidden,
  getDraft,
  onText,
  onActive,
  onSend,
}: {
  disabled: boolean;
  hidden: boolean;
  getDraft: () => string;
  onText: (text: string) => void;
  onActive: (active: boolean) => void;
  onSend: (text: string) => void;
}) {
  const capabilities = useSpeechCapabilities();
  const [mode, setMode] = useState<'dictation' | 'realtime'>('realtime');
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'finishing'>('idle');
  const [levels, setLevels] = useState<number[]>(Array(96).fill(0));
  const [error, setError] = useState('');
  const measuredLevel = useRef(0);
  useEffect(() => {
    if (state !== 'recording') return;
    const timer = setInterval(() => {
      setLevels((previous) => [
        ...previous.slice(1),
        previous.at(-1)! * 0.35 + measuredLevel.current * 0.65,
      ]);
    }, 120);
    return () => clearInterval(timer);
  }, [state]);
  const callbacks = useRef({ getDraft, onText, onActive, onSend });
  callbacks.current = { getDraft, onText, onActive, onSend };
  const operation = useRef<CaptureOperation | undefined>(undefined);
  const mounted = useRef(true);
  function release(restore: boolean) {
    const op = operation.current;
    if (!op) return;
    op.cancelled = true;
    op.abort.abort();
    operation.current = undefined;
    clearTimeout(op.timer);
    op.capture?.close();
    if (op.id) void speechRequest('openai-asr', '/capture/cancel', { id: op.id }).catch(() => {});
    if (restore) callbacks.current.onText(op.original);
    callbacks.current.onActive(false);
    if (mounted.current) setState('idle');
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      release(false);
    };
  }, []);
  useEffect(() => {
    const cancel = () => release(false);
    window.addEventListener('hh-speech-settings-changed', cancel);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('hh-identity-changed', cancel);
    return () => {
      window.removeEventListener('hh-speech-settings-changed', cancel);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('hh-identity-changed', cancel);
    };
  }, []);
  useEffect(() => {
    if (hidden || !capabilities.dictation) release(false);
  }, [hidden, capabilities.dictation]);
  function apply(text: string, original: string) {
    const next = original + (original && text ? '\n' : '') + text;
    callbacks.current.onText(next);
    return next;
  }
  async function start() {
    if (operation.current || disabled) return;
    setError('');
    setLevels(Array(96).fill(0));
    measuredLevel.current = 0;
    setState('starting');
    callbacks.current.onActive(true);
    const op: CaptureOperation = {
      abort: new AbortController(),
      cancelled: false,
      finishing: false,
      original: callbacks.current.getDraft(),
      sequence: 0,
      chain: Promise.resolve(),
      mode: capabilities.realtime ? mode : 'dictation',
    };
    operation.current = op;
    try {
      const result = await speechRequest<{ id: string; sampleRate: number }>(
        'openai-asr',
        '/capture/start',
        { mode: op.mode, locale: desktopLanguage() },
      );
      op.id = result.id;
      if (op.cancelled) {
        await speechRequest('openai-asr', '/capture/cancel', { id: result.id });
        return;
      }
      op.capture = await startSpeechCapture(result.sampleRate, op.abort.signal);
      if (op.cancelled) {
        op.capture.close();
        return;
      }
      setState('recording');
      const pump = async () => {
        if (op.cancelled || op.finishing) return;
        op.chain = op.chain.then(async () => {
          const bytes = await op.capture!.read();
          if (op.cancelled) return;
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          const samples = Math.floor(bytes.length / 2);
          let sum = 0;
          for (let i = 0; i < samples; i++) sum += (view.getInt16(i * 2, true) / 32768) ** 2;
          const rms = Math.sqrt(sum / Math.max(1, samples));
          measuredLevel.current = Math.min(1, Math.sqrt(Math.max(0, rms - 0.006)) * 3);
          await push(bytes);
        });
        try {
          await op.chain;
          if (!op.cancelled && !op.finishing && operation.current === op)
            op.timer = setTimeout(pump, 80);
        } catch {
          if (!op.cancelled) {
            release(false);
            setError(t('desktop.speech.failed'));
          }
        }
      };
      async function push(bytes: Uint8Array) {
        for (let offset = 0; offset < bytes.length; offset += 48000) {
          if (op.cancelled) return;
          const reply = await speechRequest<{ text: string }>('openai-asr', '/capture/push', {
            id: op.id!,
            sequence: op.sequence++,
            audio: audioBase64(bytes.subarray(offset, offset + 48000)),
          });
          if (!op.cancelled && op.mode === 'realtime') apply(reply.text, op.original);
        }
      }
      op.timer = setTimeout(pump, 0);
    } catch {
      if (!op.cancelled) {
        release(false);
        setError(t('desktop.speech.permissionFailed'));
      }
    }
  }
  async function finish(send: boolean) {
    const op = operation.current;
    if (!op?.id || state !== 'recording') return;
    op.finishing = true;
    setState('finishing');
    clearTimeout(op.timer);
    try {
      // Stop the device immediately; a pending upload must not keep recording audio.
      const bytes = await op.capture!.read(true);
      op.capture!.close();
      await op.chain;
      if (op.cancelled) return;
      for (let offset = 0; offset < bytes.length; offset += 48000) {
        if (op.cancelled) return;
        await speechRequest('openai-asr', '/capture/push', {
          id: op.id,
          sequence: op.sequence++,
          audio: audioBase64(bytes.subarray(offset, offset + 48000)),
        });
      }
      const result = await speechRequest<{ text: string }>('openai-asr', '/capture/finish', {
        id: op.id,
      });
      if (op.cancelled) return;
      let text = '';
      operation.current = undefined;
      op.cancelled = true;
      // Chat submission validates the exact rendered draft snapshot.
      flushSync(() => {
        text = apply(result.text, op.original);
        callbacks.current.onActive(false);
        setState('idle');
      });
      if (!result.text.trim()) setError(t('desktop.speech.noSpeech'));
      else if (send) callbacks.current.onSend(text);
    } catch {
      if (!op.cancelled) {
        release(false);
        setError(t('desktop.speech.failed'));
      }
    }
  }
  const statusLabel = t(
    state === 'starting'
      ? 'desktop.speech.starting'
      : state === 'finishing'
        ? 'desktop.speech.finishing'
        : 'desktop.speech.recording',
  );
  const statusHint = t(
    state === 'starting'
      ? 'desktop.speech.startingHint'
      : state === 'finishing'
        ? 'desktop.speech.finishingHint'
        : 'desktop.speech.recordingHint',
  );
  if (!capabilities.dictation) return null;
  return (
    <div className="speech-input">
      {state === 'idle' ? (
        <>
          {capabilities.realtime && (
            <UiSelect
              label={t('desktop.speech.inputMode')}
              className="speech-mode"
              appearance="compact"
              hideTriggerValue
              value={mode}
              disabled={disabled}
              onChange={(value) => setMode(value as typeof mode)}
              options={[
                { value: 'realtime', label: t('desktop.speech.realtimeShort') },
                { value: 'dictation', label: t('desktop.speech.dictation') },
              ]}
            />
          )}
          <button
            type="button"
            className="icon-button"
            disabled={disabled}
            aria-label={t('desktop.speech.start')}
            data-ui-tooltip={t('desktop.speech.start')}
            onClick={() => void start()}
          >
            <Icon name="mic" />
          </button>
        </>
      ) : (
        <div
          className="speech-recording"
          data-state={state}
          role="group"
          aria-label={statusLabel}
          aria-busy={state !== 'recording'}
        >
          <button
            type="button"
            className="icon-button"
            aria-label={t('desktop.speech.cancel')}
            data-ui-tooltip={t('desktop.speech.cancel')}
            onClick={() => release(true)}
          >
            <Icon name="close" />
          </button>
          <span className="speech-wave" aria-hidden="true">
            {levels.map((level, i) => (
              <i key={i} style={{ height: 1.5 + level * 24 }} />
            ))}
          </span>
          <span key={state} role="status" className="speech-status" data-ui-tooltip={statusHint}>
            <span
              className={
                state === 'recording' ? 'speech-recording-dot' : 'speech-loading-indicator'
              }
              aria-hidden="true"
            />
            {statusLabel}
          </span>
          <button
            type="button"
            className="icon-button speech-stop"
            disabled={state !== 'recording'}
            aria-label={t('desktop.speech.stop')}
            data-ui-tooltip={t('desktop.speech.stop')}
            onClick={() => void finish(false)}
          >
            <Icon name="stop" />
          </button>
          <button
            type="button"
            className="send icon-button speech-send"
            disabled={state !== 'recording'}
            aria-label={t('desktop.speech.send')}
            data-ui-tooltip={t('desktop.speech.send')}
            onClick={() => void finish(true)}
          >
            <Icon name="arrow" />
          </button>
        </div>
      )}
      {error && (
        <FeedbackToast tone="danger" blocking onDismiss={() => setError('')}>
          {error}
        </FeedbackToast>
      )}
    </div>
  );
}
