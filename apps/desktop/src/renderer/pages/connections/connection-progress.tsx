import { FeedbackToast } from '../../ui/result-toast.js';
import { useEffect, useState, type ReactNode } from 'react';
import type { ChannelApplication, ChannelPresentation } from '@hi-harness/contracts';
import { Icon, type IconName } from '../../ui/components.js';
import { LoadingSpinner } from '../../ui/loading.js';

import { createApplicationLogos } from './application-logos.js';
import { client } from '../../host/chat-client.js';

const subscribeLogo = createApplicationLogos(async (pluginId, key) => {
  const { logo } = await client.channelApplicationLogo(pluginId, key);
  if (!logo.startsWith('data:image/')) return { logo: '' };
  // An HTTP success can still contain an unreadable image. Keep showing the
  // fallback until the browser has decoded it, sharing retries with the detail.
  const image = new Image();
  image.src = logo;
  await image.decode();
  return { logo };
});

export function ApplicationLogo({
  app: { pluginId, logoKey },
  logo,
  fallback,
}: {
  app: ChannelApplication;
  logo: string;
  fallback: ReactNode;
}) {
  const [failed, setFailed] = useState<string>();
  const inline = logo !== failed ? logo : '';
  const [resolved, setResolved] = useState<{ key: string; image: string }>();
  useEffect(() => {
    if (inline || !logoKey) return;
    return subscribeLogo(pluginId, logoKey, (image) => setResolved({ key: logoKey, image }));
  }, [inline, pluginId, logoKey]);
  if (inline) return <img src={inline} alt="" onError={() => setFailed(inline)} />;
  const image = resolved && resolved.key === logoKey && resolved.image;
  return image ? <img src={image} alt="" /> : fallback;
}

export function ConnectionState({
  app,
  application,
  title,
  description,
  tone,
  percent,
  icon = 'apps',
  compact = false,
  children,
}: {
  app?: ChannelPresentation;
  application?: ChannelApplication;
  title: string;
  description?: string;
  tone?: 'busy' | 'success' | 'error' | 'cancelled';
  percent?: number | undefined;
  icon?: IconName;
  compact?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className={'connection-state' + (compact ? ' compact' : '')} data-tone={tone}>
      <div className="connection-state-mark" aria-hidden="true">
        {application ? (
          <ApplicationLogo
            app={application}
            logo={application.presentation.logo}
            fallback={<Icon name={icon} />}
          />
        ) : app?.logo ? (
          <img src={app.logo} alt="" />
        ) : (
          <Icon name={icon} />
        )}
        {tone && (
          <span className="connection-state-badge">
            {tone === 'busy' ? (
              <LoadingSpinner />
            ) : (
              <Icon
                name={
                  tone === 'success' ? 'check' : tone === 'cancelled' ? 'close' : 'shield-alert'
                }
              />
            )}
          </span>
        )}
      </div>
      <div className="connection-state-copy" role="status">
        {tone === 'error' && (
          <FeedbackToast tone="danger" description={description ?? undefined}>
            {title}
          </FeedbackToast>
        )}
        <h2>{title}</h2>
        {description && tone !== 'error' && <p>{description}</p>}
      </div>
      {percent !== undefined && <progress value={percent} max={100} aria-label={title} />}
      {children && <div className="connection-state-actions">{children}</div>}
    </section>
  );
}
