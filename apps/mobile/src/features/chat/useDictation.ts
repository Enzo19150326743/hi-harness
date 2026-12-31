import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Alert, Keyboard, Linking, Platform, type TextInput } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { useLocale } from '../../i18n/locale';

type Selection = { start: number; end: number };
type Failure =
  | 'unsupported'
  | 'unavailable'
  | 'noInput'
  | 'noSpeech'
  | 'interrupted'
  | 'timeout'
  | 'speechDenied'
  | 'micDenied';
export type DictationPhase = 'preparing' | 'ready' | 'listening' | 'finishing' | 'review';
export type LevelListener = RefObject<((level: number) => void) | null>;
type DictationEvent =
  | { id: string; kind: 'level'; level: number }
  | {
      id: string;
      kind: 'ready' | 'started' | 'partial' | 'segment' | 'final' | 'error';
      text: string;
      reason?: Failure;
    };

interface DictationModule {
  allowsOnlineRecognition(): boolean;
  setOnlineRecognition(enabled: boolean): void;
  prepare(id: string, locale: string): Promise<void>;
  start(id: string): Promise<void>;
  enteredCancelTarget(id: string): Promise<void>;
  finish(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
  addListener(name: 'onDictation', callback: (event: DictationEvent) => void): { remove(): void };
}

interface Session {
  id: string;
  selection: Selection;
  phase: DictationPhase;
  committed: string;
  partial: string;
  subscription?: { remove(): void };
}

const speech =
  Platform.OS === 'ios' || Platform.OS === 'android'
    ? requireOptionalNativeModule<DictationModule>('HhDictation')
    : null;
export const dictationPreference = speech
  ? {
      get: () => speech.allowsOnlineRecognition(),
      set: (value: boolean) => speech.setOnlineRecognition(value),
    }
  : null;
let serial = 0;

function join(left: string, right: string) {
  return left + (/[a-zA-Z0-9,.!?]$/.test(left) && /^[a-zA-Z0-9]/.test(right) ? ' ' : '') + right;
}

function transcript(session: Session) {
  return join(session.committed, session.partial);
}

function preview(original: string, session: Session) {
  const { start, end } = session.selection;
  const spoken = transcript(session);
  if (!spoken) return { text: original, selection: session.selection };
  const prefix = join(original.slice(0, start), spoken);
  return {
    text: join(prefix, original.slice(end)),
    selection: { start: prefix.length, end: prefix.length },
  };
}

function release(session: Session) {
  if (!session.subscription) return;
  session.subscription.remove();
  delete session.subscription;
  // Both the listener and the native commands are scoped by ID. Old callbacks
  // and delayed teardown cannot mutate or stop a subsequent dictation.
  // The view may already be gone when the bridge is being torn down.
  void speech?.cancel(session.id).catch(() => console.warn('Unable to cancel dictation'));
}

export function useDictation(
  value: string,
  commit: (value: string) => void,
  scope: string | undefined,
  paused: boolean,
) {
  const { t, language } = useLocale();
  const input = useRef<TextInput>(null);
  const focusWhenReady = useRef(false);
  const selection = useRef<{ value: string; range: Selection } | null>(null);
  const current = useRef<Session | null>(null);
  const meter = useRef<((level: number) => void) | null>(null);
  // Keep the chosen input mode separate from any one microphone session.
  const [voiceScope, setVoiceScope] = useState<string>();
  const voice = !!voiceScope && voiceScope === scope;
  const [take, setTake] = useState(0);
  const [state, setState] = useState<{
    phase: DictationPhase;
    text: string;
  } | null>(null);
  // Sheets stop capture. Once released, keep the final callback and any
  // interrupted text for review, but only in the same conversation.
  const active = voice && (!paused || state?.phase === 'finishing' || state?.phase === 'review');

  useLayoutEffect(() => {
    if (!voice && focusWhenReady.current) {
      focusWhenReady.current = false;
      input.current?.focus();
      if (selection.current?.value === value) {
        const { start, end } = selection.current.range;
        input.current?.setSelection(start, end);
      }
    }
  }, [voice, value]);

  const close = (keep: boolean, exitVoice = false) => {
    const session = current.current;
    current.current = null;
    if (session) {
      release(session);
      if (keep) {
        const result = preview(value, session);
        selection.current = { value: result.text, range: result.selection };
        if (result.text !== value) commit(result.text);
      }
    }
    setState(null);
    if (exitVoice) setVoiceScope(undefined);
    else setTake((count) => count + 1);
  };

  useLayoutEffect(() => {
    if (voiceScope && scope !== voiceScope) {
      selection.current = null;
      setVoiceScope(undefined);
    }
    if (!speech || !active) {
      setState(null);
      return;
    }
    const cursor = selection.current?.value === value ? selection.current.range : null;
    const session: Session = {
      id: String(++serial),
      selection:
        cursor && cursor.start >= 0 && cursor.end <= value.length
          ? cursor
          : { start: value.length, end: value.length },
      phase: 'preparing',
      committed: '',
      partial: '',
    };
    current.current = session;
    const update = (phase: DictationPhase) => {
      session.phase = phase;
      setState({ phase, text: transcript(session) });
    };
    const fail = (reason: Failure) => {
      if (current.current !== session) return;
      if (session.partial || session.committed) {
        release(session);
        update('review');
        return;
      }
      close(
        false,
        session.phase === 'preparing' || reason === 'micDenied' || reason === 'speechDenied',
      );
      const message = t(`chat.dictation.${reason}`);
      if (reason === 'micDenied' || reason === 'speechDenied') {
        Alert.alert(t('chat.dictate'), message, [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('chat.openSettings'), onPress: () => void Linking.openSettings() },
        ]);
      } else Alert.alert(t('chat.dictate'), message);
    };
    update('preparing');
    session.subscription = speech.addListener('onDictation', (event) => {
      if (current.current !== session || event.id !== session.id || session.phase === 'review')
        return;
      if (event.kind === 'level') {
        if (session.phase === 'listening') meter.current?.(event.level);
        return;
      }
      if (event.kind === 'ready') {
        if (session.phase !== 'preparing') return;
        return update('ready');
      }
      if (event.text) session.partial = event.text;
      if (event.kind === 'error') return fail(event.reason || 'unavailable');
      if (event.kind === 'final') {
        if (!session.partial && !session.committed) return fail('noSpeech');
        close(true);
        return;
      }
      if (event.kind === 'segment') {
        session.committed = join(session.committed, session.partial);
        session.partial = '';
      }
      update(session.phase === 'finishing' ? 'finishing' : 'listening');
    });
    void speech
      .prepare(session.id, language === 'zh-CN' ? 'zh-CN' : 'en-US')
      .catch(() => fail('unavailable'));
    return () => {
      current.current = null;
      release(session);
    };
  }, [scope, voiceScope, active, take, value, language]);

  const start = () => {
    const session = current.current;
    if (!session || !speech || session.phase !== 'ready') return;
    session.phase = 'listening';
    setState({ phase: 'listening', text: '' });
    void speech.start(session.id).catch(() => {
      if (current.current !== session) return;
      close(false);
      Alert.alert(t('chat.dictate'), t('chat.dictation.noInput'));
    });
  };

  const finish = () => {
    const session = current.current;
    if (!session || !speech) return;
    if (session.phase === 'review') return close(true);
    if (session.phase !== 'listening') return;
    session.phase = 'finishing';
    setState({ phase: 'finishing', text: transcript(session) });
    void speech.finish(session.id).catch(() => {
      if (current.current !== session) return;
      release(session);
      session.phase = 'review';
      setState({ phase: 'review', text: transcript(session) });
    });
  };

  return {
    visible: Boolean(speech && scope),
    phase: voice ? (state?.phase ?? 'preparing') : undefined,
    enteredCancelTarget: () => {
      const session = current.current;
      if (session?.phase === 'listening')
        void speech
          ?.enteredCancelTarget(session.id)
          .catch(() => console.warn('Haptic unavailable'));
    },
    transcript: state?.text ?? '',
    meter,
    input,
    onSelectionChange: (range: Selection) => {
      if (!voice) selection.current = { value, range };
    },
    prepare: () => {
      if (!speech || !scope || paused || voice) return;
      Keyboard.dismiss();
      setVoiceScope(scope);
    },
    start,
    finish,
    keyboard: () => {
      focusWhenReady.current = true;
      close(false, true);
    },
    cancel: () => close(false),
  };
}
