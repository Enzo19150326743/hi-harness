const messages = {
  'zh-CN': {
    time: 'Runtime 时间',
    zone: '显示时区',
    local: '本地',
    sync: '同步时间',
    busy: '同步中…',
    last: '上次同步',
    account: '账号',
    agent: '助手 ID',
    retry: '重新同步',
    error: '无法读取 Runtime 时间，请检查连接后重试。',
  },
  en: {
    time: 'Runtime time',
    zone: 'Display time zone',
    local: 'Local',
    sync: 'Sync time',
    busy: 'Syncing…',
    last: 'Last sync',
    account: 'Account',
    agent: 'Assistant ID',
    retry: 'Retry sync',
    error: 'Could not read Runtime time. Check your connection and try again.',
  },
};

export function mount(element, context) {
  const locale = context.locale === 'en' ? 'en' : 'zh-CN';
  const text = messages[locale];
  const root = element.attachShadow({ mode: 'open' });
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = new URL('./style.css', import.meta.url).href;
  const panel = document.createElement('section');
  panel.innerHTML = `
    <header>
      <strong>${text.time}</strong>
      <div role="group" aria-label="${text.zone}">
        <button aria-pressed="true">${text.local}</button>
        <button aria-pressed="false">UTC</button>
      </div>
    </header>
    <div class="clock">
      <svg aria-hidden="true" viewBox="0 0 160 160">
        <circle cx="80" cy="80" r="78"/>
        ${Array.from({ length: 60 }, (_, i) => `<path transform="rotate(${i * 6} 80 80)" d="M80 9v${i % 5 ? 3 : 8}"/>`).join('')}
        <path id="hour" d="M80 80V45"/>
        <path id="minute" d="M80 80V26"/>
        <path id="second" d="M80 91V19"/>
        <circle cx="80" cy="80" r="4"/>
      </svg>
      <div>
        <time>--:--:--</time>
        <div class="date">—</div>
        <div class="zone"></div>
      </div>
    </div>
    <footer>
      <span role="status"></span>
      <button class="sync">${text.sync}</button>
    </footer>
    <dl>
      <div><dt>${text.account}</dt><dd>—</dd></div>
      <div><dt>${text.agent}</dt><dd>—</dd></div>
    </dl>`;
  root.append(style, panel);
  const find = (selector) => panel.querySelector(selector);
  const zones = panel.querySelectorAll('header button');
  const sync = find('.sync');
  const status = find('[role="status"]');
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let sample;
  let received;
  let utc = false;
  let failed = false;
  const pad = (n) => String(n).padStart(2, '0');
  function time(date) {
    return utc
      ? [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()]
      : [date.getHours(), date.getMinutes(), date.getSeconds()];
  }
  function render() {
    if (!sample) return;
    const now = new Date(sample.now + performance.now() - received);
    const [h, m, s] = time(now);
    find('time').textContent = [h, m, s].map(pad).join(':');
    const zone = utc ? 'UTC' : local;
    find('.date').textContent = now.toLocaleDateString(locale, {
      timeZone: zone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    find('.zone').textContent = zone;
    for (const [id, angle] of [
      ['hour', 30 * h + m / 2],
      ['minute', 6 * m + s / 10],
      ['second', 6 * s],
    ]) {
      find('#' + id).setAttribute('transform', `rotate(${angle} 80 80)`);
    }
    if (!failed) {
      const synced = text.last + ' ' + time(new Date(sample.now)).map(pad).join(':');
      if (status.textContent !== synced) status.textContent = synced;
    }
  }
  zones.forEach((button, index) => {
    button.onclick = () => {
      utc = index === 1;
      zones.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
      render();
    };
  });
  async function refresh() {
    sync.disabled = true;
    sync.textContent = text.busy;
    try {
      const next = await context.client.request('GET', '/status');
      if (context.signal.aborted) return;
      sample = next;
      received = performance.now();
      failed = false;
      find('dd').textContent = next.accountId;
      find('dl div:last-child dd').textContent = next.agentId;
      render();
    } catch {
      if (context.signal.aborted) return;
      failed = true;
      status.textContent = text.error;
      context.showFeedback?.(panel, text.error, 'danger');
    } finally {
      sync.disabled = false;
      sync.textContent = failed ? text.retry : text.sync;
    }
  }
  sync.onclick = refresh;
  void refresh();
  const timer = setInterval(render, 1000);
  return {
    unmount() {
      clearInterval(timer);
      root.replaceChildren();
    },
  };
}
