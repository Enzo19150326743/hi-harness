import { useContext, useEffect, useState } from 'react';
import { OpenChatPreview } from './cards/preview-context.js';
import { chatAttachmentContentPath } from '@hi-harness/client-sdk';
import {
  attachmentIdFromPath,
  CHAT_ATTACHMENT_ID_PATTERN,
} from '@hi-harness/contracts/chat-attachment';
import { desktopIdentity } from '../../host/account-client.js';
import { desktopBridge } from '../../host/desktop-bridge.js';
import { t } from '../../i18n/locale.js';
import { Drawer } from '../../ui/components.js';
import { LoadingSpinner } from '../../ui/loading.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { attachmentRequest } from './attachments.js';

import type { ImageSource } from '../../host/chat-client.js';

export function attachmentImage(file: { path: string } | { attachmentId: string }) {
  const id = 'path' in file ? attachmentIdFromPath(file.path) : file.attachmentId;
  if (!id || !CHAT_ATTACHMENT_ID_PATTERN.test(id)) return;
  return {
    route: chatAttachmentContentPath(id),
    ...('path' in file && { filePath: file.path }),
  };
}

// Drafts and sent messages share the same bytes, scoped to the current identity.
const previews = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
let previewBytes = 0;

function removePreview(key: string) {
  const source = previews.get(key);
  if (source !== undefined) {
    previewBytes -= source.length;
    previews.delete(key);
  }
}

function loadImage(key: string, image: ImageSource, identity: string | null) {
  const existing = pending.get(key);
  if (existing) return existing;
  const request = import('../../host/chat-client.js')
    .then(({ readChatImage }) => readChatImage(image, identity))
    .then((source) => {
      if (identity !== desktopIdentity()) throw new Error('identity_changed');
      if (pending.get(key) !== request || source.length > 28_000_000) return source;
      while (previews.size >= 24 || previewBytes + source.length > 28_000_000) {
        removePreview(previews.keys().next().value!);
      }
      previews.set(key, source);
      previewBytes += source.length;
      return source;
    })
    .finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
  pending.set(key, request);
  return request;
}

interface ImageActions {
  preview(): void;
  copy(): Promise<void>;
}

// A context-menu action uses the same loaded image as a click, including for linked images.
const actions = new WeakMap<Element, ImageActions>();
export function imageActions(target: Element) {
  const element = target.closest<HTMLElement>('.chat-image');
  const action = element && actions.get(element);
  return action ? { ...action, path: element.dataset.imagePath } : undefined;
}

export async function previewChatImage(image: ImageSource, refresh = false) {
  const identity = desktopIdentity();
  const key = JSON.stringify([identity, image.route ?? image.filePath]);
  if (refresh && image.route === undefined) {
    // A workspace file may have changed since a thumbnail read began.
    pending.delete(key);
    removePreview(key);
  }
  const data = previews.get(key) ?? (await loadImage(key, image, identity));
  return {
    kind: 'image',
    mimeType: data.slice(5, data.indexOf(';')),
    base64: data.slice(data.indexOf(',') + 1),
  } as const;
}

export function ChatImage({
  image,
  name,
  linked = false,
}: {
  image: ImageSource | undefined;
  name: string;
  linked?: boolean;
}) {
  const identity = desktopIdentity();
  const openPreview = useContext(OpenChatPreview);
  const key = JSON.stringify([identity, image?.route ?? image?.filePath]);
  const [loaded, setLoaded] = useState<{ key: string; source?: string }>();
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const source = (loaded?.key === key ? loaded.source : undefined) ?? previews.get(key);
  useEffect(() => {
    if (!image || source) return;
    let active = true;
    setError('');
    loadImage(key, image, identity).then(
      (value) => {
        if (active && identity === desktopIdentity()) setLoaded({ key, source: value });
      },
      () => {
        if (active) setLoaded({ key });
      },
    );
    return () => {
      active = false;
    };
  }, [key, source, identity]);
  if (!image || (!source && loaded?.key === key))
    return <span title={t('desktop.attachments.imageUnavailable')}>{name}</span>;

  function payload() {
    if (!source || identity !== desktopIdentity()) throw new Error('identity_changed');
    return {
      mimeType: source.slice(5, source.indexOf(';')),
      base64: source.slice(source.indexOf(',') + 1),
    };
  }
  async function copy() {
    await attachmentRequest('copyImage', payload(), identity);
  }
  function preview() {
    if (!source || identity !== desktopIdentity()) return;
    const title = image?.filePath?.split('/').pop() || name;
    if (openPreview && image) return openPreview({ title, image });
    if (!desktopBridge()) return setExpanded(true);
    void attachmentRequest(
      'previewArtifactImage',
      {
        name:
          /^[^/\x00-\x1f\x7f]{1,255}$/.test(title) && title !== '.' && title !== '..'
            ? title
            : t('desktop.markdown.image'),
        ...payload(),
      },
      identity,
    ).catch(() => setError(t('desktop.attachments.previewUnavailable')));
  }

  const content = source ? (
    <img src={source} alt={name} />
  ) : (
    <span className="chat-image-placeholder" aria-label={t('desktop.attachments.loadingImage')}>
      <LoadingSpinner />
    </span>
  );
  return (
    <span
      className="chat-image"
      data-image-path={image.filePath}
      ref={(element) => {
        if (element && source) {
          actions.set(element, { preview, copy });
          return () => {
            actions.delete(element);
          };
        }
      }}
    >
      {linked ? (
        content
      ) : (
        <button
          type="button"
          aria-label={t('desktop.attachments.openImagePreview', { name })}
          disabled={!source}
          onClick={preview}
        >
          {content}
        </button>
      )}
      {expanded && source && (
        <Drawer title={name} onClose={() => setExpanded(false)}>
          <img className="artifact-image" src={source} alt={name} />
        </Drawer>
      )}
      {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
    </span>
  );
}
