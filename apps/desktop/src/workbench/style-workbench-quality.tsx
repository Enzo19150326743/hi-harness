import { Tabs } from '@heroui/react';
import { useState } from 'react';
import { Icon, type IconName } from '../renderer/ui/components.js';
import { UiEmptyState } from '../renderer/ui/ui-empty-state.js';
import {
  sidechatEmptyCopy,
  type SidechatEmptyKind,
} from '../renderer/pages/chat/sidechat-empty-copy.js';
import { SidechatRuntimePlaceholder } from '../renderer/pages/chat/sidechats.js';
import { wbText } from './style-workbench-copy.js';
import { t } from '../renderer/i18n/locale.js';
import './style-workbench-quality.css';

export function EmptyStateSamples() {
  const samples: (
    | { kind: Exclude<SidechatEmptyKind, 'runtime'>; icon: IconName }
    | { kind: 'runtime' }
  )[] = [
    { kind: 'chats', icon: 'list' },
    { kind: 'search', icon: 'search' },
    { kind: 'runtime' },
    { kind: 'archived', icon: 'folder' },
  ];
  return (
    <div className="wb-empty-state-grid">
      {samples.map((sample) => (
        <div className="wb-empty-state-sample" key={sample.kind}>
          {sample.kind === 'runtime' ? (
            <SidechatRuntimePlaceholder />
          ) : (
            <UiEmptyState
              size="sm"
              {...sidechatEmptyCopy(sample.kind)}
              media={<Icon name={sample.icon} />}
            />
          )}
        </div>
      ))}
    </div>
  );
}

export function ResponsiveControlSamples() {
  const [width, setWidth] = useState(320);
  const tabs = [
    { id: 'runs', label: t('desktop.chat.runHistory') },
    { id: 'schedules', label: t('desktop.chat.scheduledTasks') },
    { id: 'archive', label: t('desktop.chat.partnerArchive') },
  ];
  return (
    <div className="wb-responsive-samples">
      <div className="wb-inline" aria-label={wbText('sampleWidth')}>
        {[220, 320, 480].map((value) => (
          <button
            type="button"
            className="pill"
            key={value}
            aria-pressed={value === width}
            onClick={() => setWidth(value)}
          >
            {value}px
          </button>
        ))}
      </div>
      <div className="wb-responsive-frame" style={{ width }}>
        <Tabs variant="primary" defaultSelectedKey="runs">
          <Tabs.ListContainer>
            <Tabs.List className="runs-tabs" aria-label={wbText('responsiveControls')}>
              {tabs.map(({ id, label }) => (
                <Tabs.Tab key={id} id={id} aria-label={label} data-ui-tooltip={label}>
                  <span className="runs-tab-label">{label}</span>
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
      </div>
      <p className="wb-quality-note">{wbText('responsiveHint')}</p>
    </div>
  );
}

export function DividerSamples() {
  return (
    <div className="wb-divider-samples">
      <div>
        <span>{wbText('horizontalDivider')}</span>
        <hr />
      </div>
      <div className="wb-divider-columns">
        <span>{wbText('navigationSurface')}</span>
        <span>{wbText('contentSurface')}</span>
      </div>
      <code>var(--hh-divider-width)</code>
    </div>
  );
}
