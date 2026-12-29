import { useId, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../../i18n/locale.js';
import { Icon } from '../../../ui/components.js';
import { ArtifactPreviewPanel, chatPreviewKey, type ChatPreview } from './artifact-cards.js';

export type PreviewSelection = {
  conversationId: string;
  artifact: ChatPreview;
  tabs: ChatPreview[];
};

function TabIcon({ tab }: { tab: ChatPreview }) {
  if ('webUrl' in tab || ('url' in tab && tab.url)) return <Icon name="globe" />;
  const path = 'path' in tab ? tab.path : '';
  if ('image' in tab || /[.](png|jpe?g|gif|webp)$/i.test(path ?? '')) {
    return (
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      >
        <rect x="1.5" y="1.5" width="13" height="13" rx="3" />
        <circle cx="5.5" cy="5.5" r="1.3" />
        <path d="m2 12 3-3 2 2 4-5 3.5 4" />
      </svg>
    );
  }
  const ext = path?.split('.').at(-1)?.toLowerCase();
  const format = ext && /^(pptx?|xlsx?|docx?|pdf)$/.test(ext) ? ext.slice(0, 3) : undefined;
  if (!format) return <Icon name="file" />;
  return (
    <span className="preview-format" data-format={format} aria-hidden="true">
      {format === 'pdf' ? 'PDF' : format === 'doc' ? 'W' : format[0]?.toUpperCase()}
    </span>
  );
}

export function PreviewPane({
  selection,
  onChange,
  onClose,
}: {
  selection: PreviewSelection;
  onChange(next: PreviewSelection): void;
  onClose(): void;
}) {
  const { conversationId, artifact, tabs } = selection;
  const current = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(56);
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const clamp = (n: number) => Math.max(32, Math.min(72, n));
  useLayoutEffect(() => {
    const main = panel.current?.closest<HTMLElement>('.app-main');
    if (!main) return;
    main.style.setProperty('--artifact-panel-width', width + '%');
    return () => {
      main.style.removeProperty('--artifact-panel-width');
    };
  }, [width]);
  useLayoutEffect(() => {
    current.current?.focus({ preventScroll: true });
    current.current?.parentElement?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [artifact]);
  function closeTab(tab: ChatPreview) {
    const remaining = tabs.filter((item) => item !== tab);
    if (!remaining.length) return onClose();
    const next =
      tab === artifact ? remaining[Math.min(tabs.indexOf(tab), remaining.length - 1)]! : artifact;
    onChange({ conversationId, tabs: remaining, artifact: next });
    if (next === artifact) current.current?.focus({ preventScroll: true });
  }
  const closeLabel = t('desktop.chat.closeAllPreviews');
  const expandLabel = t(expanded ? 'desktop.artifacts.restore' : 'desktop.artifacts.maximize');
  return (
    <aside
      className="chat-artifact-panel"
      ref={panel}
      data-expanded={expanded}
      aria-label={t('desktop.chat.artifactPreview')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          if (expanded) setExpanded(false);
          else closeTab(artifact);
        }
      }}
    >
      <div
        className="preview-resize"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={t('desktop.chat.resizePreview')}
        aria-valuemin={32}
        aria-valuemax={72}
        aria-valuenow={Math.round(width)}
        onDoubleClick={() => setWidth(56)}
        onPointerDown={(event) => {
          if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const box = panel.current?.closest('.app-main')?.getBoundingClientRect();
          if (box?.width) setWidth(clamp((100 * (box.right - event.clientX)) / box.width));
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setWidth(clamp(width + (event.key === 'ArrowLeft' ? 2 : -2)));
        }}
      />
      <header className="chat-artifact-header">
        <div
          className="preview-tabs"
          role="tablist"
          aria-label={t('desktop.chat.artifactPreview')}
          onWheel={(event) => {
            if (!event.deltaX && !event.ctrlKey && !event.shiftKey) {
              event.currentTarget.scrollLeft += event.deltaY;
            }
          }}
        >
          {tabs.map((tab, index) => {
            const active = artifact === tab;
            const label = t('desktop.chat.closeArtifactPreview') + ' · ' + tab.title;
            return (
              <div key={chatPreviewKey(tab)} className="preview-tab" data-active={active}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  ref={active ? current : undefined}
                  id={id + '-tab-' + index}
                  aria-controls={active ? id : undefined}
                  data-ui-tooltip={tab.title}
                  onClick={() => onChange({ ...selection, artifact: tab })}
                  onKeyDown={(event) => {
                    let next: number;
                    switch (event.key) {
                      case 'ArrowLeft':
                        next = (index + tabs.length - 1) % tabs.length;
                        break;
                      case 'ArrowRight':
                        next = (index + 1) % tabs.length;
                        break;
                      case 'Home':
                        next = 0;
                        break;
                      case 'End':
                        next = tabs.length - 1;
                        break;
                      case 'Delete':
                        event.preventDefault();
                        closeTab(tab);
                        return;
                      default:
                        return;
                    }
                    event.preventDefault();
                    onChange({ ...selection, artifact: tabs[next]! });
                  }}
                >
                  <TabIcon tab={tab} />
                  <span className="preview-tab-title">{tab.title}</span>
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={label}
                  data-ui-tooltip={label}
                  onClick={() => closeTab(tab)}
                >
                  <Icon name="close" />
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="icon-button preview-expand"
          aria-label={expandLabel}
          data-ui-tooltip={expandLabel}
          aria-pressed={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d={expanded ? 'M2 6h4V2m8 8h-4v4' : 'M2 6V2h4m8 8v4h-4'} />
          </svg>
        </button>
        <button
          type="button"
          className="icon-button preview-close-all"
          aria-label={closeLabel}
          data-ui-tooltip={closeLabel}
          onClick={onClose}
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            aria-hidden="true"
          >
            <rect x="1.5" y="2" width="13" height="12" rx="2.6" />
            <path d="M9.5 2v12" />
          </svg>
        </button>
      </header>
      <div
        className="preview-tab-content"
        id={id}
        role="tabpanel"
        aria-labelledby={id + '-tab-' + tabs.indexOf(artifact)}
      >
        <ArtifactPreviewPanel
          key={conversationId + ':' + chatPreviewKey(artifact)}
          conversationId={conversationId}
          artifact={artifact}
        />
      </div>
    </aside>
  );
}
