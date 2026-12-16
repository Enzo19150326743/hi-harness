import { useEffect, useRef, useState } from 'react';
import type { Media } from './runtime';
import { Icon, useCopy } from './ui/index';

interface MediaProps {
  item: Media;
  read: (path: string, signal: AbortSignal) => Promise<Blob>;
}

export function InlineImage(props: MediaProps) {
  const t = useCopy();
  const placeholder = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!placeholder.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    });
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, []);
  return visible ? (
    <AttachmentView {...props} />
  ) : (
    <small ref={placeholder}>{t('加载图片…', 'Loading image…')}</small>
  );
}

export function AttachmentView({ item, read }: MediaProps) {
  const t = useCopy();
  const [url, setUrl] = useState('');
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [attempt, retry] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!item.image && !attempt) return;
    const request = new AbortController();
    let objectUrl = '';
    setLoading(true);
    setError(false);
    void read(item.path, request.signal)
      .then((blob) => {
        if (request.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        if (item.image) setUrl(objectUrl);
        else {
          const link = document.createElement('a');
          link.href = objectUrl;
          link.download = item.name;
          link.click();
        }
      })
      .catch(() => {
        if (!request.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => {
      request.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [item.path, item.image, item.name, read, attempt]);
  if (error || !item.image)
    return (
      <button className="file-chip" disabled={loading} onClick={() => retry((n) => n + 1)}>
        {error ? t('重试', 'Retry') : loading ? '…' : <Icon name="download" size={16} />}{' '}
        {item.name}
      </button>
    );
  if (!url || loading) return <small>{t('加载图片…', 'Loading image…')}</small>;
  return (
    <>
      <button className="attachment" onClick={() => dialog.current?.showModal()}>
        <img alt={item.name} src={url} onError={() => setError(true)} />
      </button>
      <dialog ref={dialog} className="preview" onClick={() => dialog.current?.close()}>
        <button aria-label={t('关闭', 'Close')}>
          <Icon name="close" />
        </button>
        <img src={url} alt={item.name} />
      </dialog>
    </>
  );
}
