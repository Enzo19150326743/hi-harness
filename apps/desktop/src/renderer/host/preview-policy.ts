import { localPreviewPolicy } from '@hi-harness/contracts';
import { desktopBridge, installedWindows } from './desktop-bridge.js';

// These documents are read by the device host, never by the text preview endpoint.
export function chatPreviewPolicy(path: string) {
  if ((desktopBridge() || installedWindows()) && /[^/\\][.](?:pdf|pptx?|xlsx?|docx?)$/i.test(path))
    return { kind: 'document', maxBytes: 20 * 1024 * 1024 } as const;
  return localPreviewPolicy(path);
}

export function previewUrl(value: string) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {
    // Invalid URLs from message text and artifact metadata are not navigable.
  }
}
