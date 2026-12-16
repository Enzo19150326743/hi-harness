import { useState, useEffect, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { defaultPalettes, type ColorMode } from './tokens/index';
import {
  ThemeProvider,
  LocaleProvider,
  ConnectionStatusBanner,
  Icon,
  useCopy,
  type Locale,
} from './ui/index';
import { openConnection, type Host } from './browser';
import { profiles } from './storage';
import { Brand, Shell } from './Shell';
import './style.css';
import { deviceProfile } from './device-info';
import { PairingScanner } from './PairingScanner';
import { DeviceField, StatusPill } from './Connection';

let invite = /^#\/pair\?d=/.test(location.hash) ? location.hash : '';
if (invite) history.replaceState(history.state, '', location.pathname + location.search);

export type Session = Awaited<ReturnType<typeof openConnection>>;
function App() {
  const [locale, setLocale] = useState<Locale>('zh-CN'),
    [mode, setMode] = useState<ColorMode>('light');
  const [session, setSession] = useState<Session | 'demo'>();
  const [hosts, setHosts] = useState<Host[]>([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.style.colorScheme = mode;
  }, [locale, mode]);
  useEffect(() => {
    const initial = invite;
    invite = '';
    if (initial) void open(initial);
    else
      profiles()
        .then(setHosts)
        .catch((e) => setError(e.message));
  }, []);
  async function open(value: string | Host, name?: string) {
    setBusy(true);
    setError('');
    try {
      const saved = await profiles();
      setHosts(saved);
      const opened = await openConnection(value, saved, name);
      try {
        setHosts(await profiles(opened.host));
      } catch (error) {
        opened.connection.close();
        throw error;
      }
      setSession(opened);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function leave(id?: string | null) {
    if (session && session !== 'demo') session.connection.close();
    setSession(undefined);
    setError('');
    if (id !== undefined) {
      setBusy(true);
      try {
        setHosts(await profiles(id));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    }
  }
  const preferences = {
    mode,
    locale,
    toggleTheme: () => setMode(mode === 'dark' ? 'light' : 'dark'),
    toggleLanguage: () => setLocale(locale === 'zh-CN' ? 'en' : 'zh-CN'),
  };
  const colors = Object.fromEntries(
    Object.entries(defaultPalettes[mode]).map(([k, v]) => ['--' + k, v]),
  ) as CSSProperties;
  return (
    <ThemeProvider mode={mode}>
      <LocaleProvider locale={locale}>
        <div className="app" style={colors}>
          {session ? (
            <Shell session={session} leave={leave} {...preferences} />
          ) : (
            <Connect
              hosts={hosts}
              busy={busy}
              open={open}
              error={error}
              remove={leave}
              demo={() => {
                setError('');
                setSession('demo');
              }}
              {...preferences}
            />
          )}
        </div>
      </LocaleProvider>
    </ThemeProvider>
  );
}
export interface Preferences {
  mode: ColorMode;
  locale: Locale;
  toggleTheme: () => void;
  toggleLanguage: () => void;
}
function Connect({
  hosts,
  busy,
  error,
  open,
  remove,
  demo,
  toggleLanguage,
  toggleTheme,
  mode,
}: Preferences & {
  hosts: Host[];
  busy: boolean;
  error: string;
  open: (v: string | Host, name?: string) => void;
  remove: (id: string) => void;
  demo: () => void;
}) {
  const t = useCopy();
  const [name, setName] = useState(() => deviceProfile().deviceName);
  const [uri, setUri] = useState('');
  return (
    <div className="entry">
      <header>
        <div className="row">
          <button onClick={toggleLanguage}>{t('English', '中文')}</button>
          <button aria-label={t('切换主题', 'Theme')} onClick={toggleTheme}>
            <Icon name={mode === 'light' ? 'moon' : 'sun'} />
          </button>
        </div>
      </header>
      <main className="pair">
        <Brand welcomeSize={hosts.length ? 62 : 112} />
        <h1>{t('连接你的主机', 'Connect to a host')}</h1>
        <p>
          {t(
            '在桌面端「设置 → 多端连接」生成 Hub 或加密直连配对码，扫码或粘贴链接连接。',
            'On desktop, open Settings → Multi-device. Scan the Hub or encrypted Direct pairing code, or paste its link.',
          )}
        </p>
        <ConnectionStatusBanner
          state={busy ? 'connecting' : 'offline'}
          transport="Hub E2EE / Direct E2EE"
        />
        {error && (
          <p role="alert">
            {t(
              '操作失败，请检查配对链接、浏览器支持和主机状态。',
              'Check your pairing link, browser support and host status.',
            )}{' '}
            {error}
          </p>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            open(uri, name);
            setUri('');
          }}
        >
          <DeviceField name={name} setName={setName} />
          <PairingScanner
            disabled={busy}
            onPair={(value) => {
              setUri('');
              void open(value, name);
            }}
          />
          <label htmlFor="uri">{t('配对链接', 'Pairing link')}</label>
          <input
            id="uri"
            autoComplete="off"
            type="password"
            placeholder="hhpair://… / https://…#/pair?d=…"
            value={uri}
            onChange={(e) => setUri(e.target.value)}
          />
          <button className="primary" disabled={busy || !uri.trim()}>
            {t('连接', 'Pair & Connect')}
          </button>
        </form>
        {!!hosts.length && (
          <section>
            <h3>{t('已保存的主机', 'Saved hosts')}</h3>
            {hosts.map((host) => (
              <div key={host.profileId} className="row saved">
                <button disabled={busy} onClick={() => open(host)}>
                  {host.hostName}
                  <small>{host.accountId}</small>
                  <StatusPill host={host} />
                </button>
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() => {
                    if (confirm(t('移除此主机和本机密钥？', 'Remove this host and its local key?')))
                      remove(host.profileId);
                  }}
                >
                  {t('移除', 'Remove')}
                </button>
              </div>
            ))}
          </section>
        )}
        <button className="demo" disabled={busy} onClick={demo}>
          {t('离线演示模式', 'Demo Mode')}
        </button>
      </main>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
