import { desktopBridge } from '../../host/desktop-bridge.js';
import { desktopIdentity } from '../../host/account-client.js';
export interface SpeechCapture {
  read(end?: boolean): Promise<Uint8Array>;
  close(): void;
}
export function audioBase64(bytes: Uint8Array) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}
export function audioBytes(base64: string) {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}
/** Capture device audio locally, including when the connected Runtime is remote. */
export async function startSpeechCapture(
  sampleRate: number,
  signal: AbortSignal,
): Promise<SpeechCapture> {
  const bridge = desktopBridge(),
    identity = desktopIdentity();
  if (bridge) {
    const stop = () => {
      void bridge.postMessage({ method: 'speechCaptureStop', identity }).catch(() => {});
    };
    const abort = () => stop();
    if (signal.aborted) throw new Error('speech_capture_cancelled');
    signal.addEventListener('abort', abort, { once: true });
    try {
      await bridge.postMessage({ method: 'speechCaptureStart', sampleRate, identity });
      if (signal.aborted) {
        stop();
        throw new Error('speech_capture_cancelled');
      }
    } finally {
      signal.removeEventListener('abort', abort);
    }
    return {
      async read(end = false) {
        const reply = (await bridge.postMessage({
          method: 'speechCaptureRead',
          end,
          identity,
        })) as { audio: string };
        return audioBytes(reply.audio);
      },
      close() {
        void bridge.postMessage({ method: 'speechCaptureStop', identity }).catch(() => {});
      },
    };
  }
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('microphone_unavailable');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  let context: AudioContext | undefined;
  try {
    context = new AudioContext({ sampleRate });
    await context.resume();
    const source = context.createMediaStreamSource(stream),
      processor = context.createScriptProcessor(4096, 1, 1),
      silent = context.createGain();
    silent.gain.value = 0;
    source.connect(processor);
    processor.connect(silent);
    silent.connect(context.destination);
    let pending: Uint8Array[] = [],
      size = 0,
      closed = false;
    processor.onaudioprocess = (event) => {
      if (closed) return;
      const input = event.inputBuffer.getChannelData(0),
        ratio = event.inputBuffer.sampleRate / sampleRate;
      const count = Math.floor(input.length / ratio),
        bytes = new Uint8Array(count * 2),
        view = new DataView(bytes.buffer);
      for (let i = 0; i < count; i++)
        view.setInt16(
          i * 2,
          Math.round(Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] ?? 0)) * 32767),
          true,
        );
      size += bytes.length;
      if (size > sampleRate * 2 * 10) {
        close();
        return;
      }
      pending.push(bytes);
    };
    function close() {
      if (closed) return;
      closed = true;
      processor.onaudioprocess = null;
      source.disconnect();
      processor.disconnect();
      silent.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      void context?.close();
    }
    return {
      async read(end = false) {
        if (closed) throw new Error('speech_capture_expired');
        if (end) close();
        const result = new Uint8Array(size);
        let offset = 0;
        for (const chunk of pending) {
          result.set(chunk, offset);
          offset += chunk.length;
        }
        pending = [];
        size = 0;
        return result;
      },
      close,
    };
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    void context?.close();
    throw error;
  }
}
