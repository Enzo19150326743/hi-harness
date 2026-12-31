import { client } from '../src/renderer/host/chat-client.js';

const kind = 'antigravity';
let chat;
const url =
  'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=fixture';
let cancelled = false;
let finish;

export function configureAntigravity(screen) {
  if (screen === 'runtime') {
    let saved = false;
    let remote = false;
    let unreadable = true;
    const status = () => ({
      kind,
      installed: true,
      localRuntime: !remote,
      commandHint: remote ? 'remote-agy acp --login' : 'agy acp --login',
      canManage: true,
      savedCredentialUnreadable: unreadable,
      providerConfigured: saved,
      apiKeyVerified: saved,
      maskedCredential: saved ? 'test••••cret' : undefined,
    });
    let unavailable = true;
    client.harnessSetupStatus = async (id) => {
      if (id !== kind) return null;
      if (unavailable) {
        unavailable = false;
        throw Error('Temporary setup read failure');
      }
      return status();
    };
    let checks = 0;
    client.antigravityLogin = async ({ action, flowId, answer }) => {
      if (action === 'check') return { phase: checks++ ? 'required' : 'unverified' };
      if (action === 'start' || action === 'status')
        return { phase: 'waiting', flowId: 'fixture', url };
      if (flowId !== 'fixture') throw Error('Missing flow');
      if (action === 'cancel') {
        cancelled = true;
        return { phase: 'cancelled' };
      }
      if (
        action !== 'complete' ||
        answer !==
          (remote ? 'https://antigravity.google/oauth-callback?code=mock&state=fixture' : '4/mock')
      )
        throw Error('Unexpected submission');
      return new Promise((resolve) => {
        finish = () => resolve({ phase: 'signedIn' });
      });
    };
    client.configureGemini = async (input, id) => {
      if (id !== kind) throw Error('Wrong credential target');
      if (unreadable && !input.clear) throw Error('Expected an explicit reset');
      if (input.clear && saved) {
        remote = true;
        checks = 0;
      }
      if (input.clear) unreadable = false;
      if (input.apiKey === 'invalid') return { status: 'failed', setup: status() };
      saved = !input.clear && input.apiKey === 'test-secret';
      unavailable = saved;
      return { status: 'completed', setup: status() };
    };
    return null;
  }
  chat = {
    conversationId: 'agy-chat',
    kind,
    profileId: kind,
    purpose: 'main',
    permission: 'ask',
    messages: [],
    events: [],
    runs: [],
    status: 'succeeded',
    canSend: true,
  };
  Object.assign(client, {
    profiles: async () => [{ profileId: kind, kind, availability: 'ready' }],
    models: async () => [],
    watch: () => ({ close() {}, refresh() {} }),
    get: async () => chat,
    selectRuntime: async (id, input) => {
      if (id !== chat.conversationId || input.profileId !== kind) throw Error('Wrong profile');
      chat = { ...chat, permission: input.permission };
      return chat;
    },
  });
  return chat;
}

export async function verifyAntigravity(screen, waitFor, changeLanguage, scanRequests) {
  const text = () => document.body.innerText;
  const button = (selector, label) =>
    waitFor(() =>
      [...document.querySelectorAll(selector)].find(
        (el) => el.textContent.includes(label) && !el.disabled,
      ),
    );
  if (screen === 'runtime') {
    (await button('.settings-list-row', 'Antigravity')).click();
    const field = () => document.querySelector('.runtime-inspector .cr-gemini-form input');
    await waitFor(() => text().includes('无法读取 API Key 设置'));
    if (text().includes('agy acp --login')) throw Error('Setup failure shown as missing login');
    await changeLanguage('en');
    await waitFor(() => text().includes('Could not load API key settings'));
    (await button('.runtime-inspector button', 'Retry')).click();
    await waitFor(() => text().includes('The saved key is unreadable'));
    if (field()) throw Error('Damaged credentials must be reset before replacement');
    await changeLanguage('zh-CN');
    await waitFor(() => text().includes('已保存的密钥无法读取'));
    (await button('.runtime-inspector button', '重置密钥')).click();
    const inspector = () => document.querySelector('.runtime-inspector').innerText;
    await waitFor(() => field()?.type === 'password' && inspector().includes('CLI 登录状态未验证'));
    if (inspector().includes('agy acp --login')) throw Error('Prompted login before checking');
    const auth = (label) => button('.runtime-inspector button', label);
    if (text().includes('Runtime 已连接')) throw Error('CLI availability implies sign-in');
    (await auth('检查登录')).click();
    await waitFor(() => text().includes('请检查网络'));
    if (/登录 Antigravity|agy acp --login|复制登录命令/.test(inspector()))
      throw Error('Transient error prompted login');
    (await auth('检查登录')).click();
    await waitFor(() => text().includes('CLI 未登录或凭据已过期'));
    await changeLanguage('en');
    let copied, opened;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value) => {
          copied = value;
        },
      },
    });
    document.addEventListener('click', (event) => {
      const anchor = event.target.closest('.runtime-inspector a');
      if (anchor?.href === url) {
        event.preventDefault();
        opened = anchor.href;
      }
    });
    const signIn = async (zh) => {
      copied = opened = finish = undefined;
      (await auth(zh ? '登录 Antigravity' : 'Sign in to Antigravity')).click();
      (
        await button('.runtime-inspector a', zh ? '打开浏览器登录' : 'Open browser to sign in')
      ).click();
      (await auth(zh ? '复制登录链接' : 'Copy sign-in link')).click();
      await waitFor(() => opened === url && copied === url);
      const input = await waitFor(() =>
        document.querySelector('.runtime-inspector input[autocomplete="off"]'),
      );
      for (const [value, message] of [
        ['bad\ncode', zh ? '请输入单行' : 'Enter a single code'],
        [
          'https://antigravity.google/oauth-callback?code=mock&state=old',
          zh ? '与本次登录不匹配' : 'doesn’t match the current sign-in',
        ],
      ]) {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', value);
        const event = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData,
        });
        if (input.dispatchEvent(event)) throw Error('Invalid paste accepted');
        const alert = await waitFor(() =>
          [...document.querySelectorAll('.runtime-inspector [role="alert"]')].find((el) =>
            el.textContent.includes(message),
          ),
        );
        if (
          getComputedStyle(alert).color ===
            getComputedStyle(document.querySelector('.agy-login-paste')).color ||
          alert.getBoundingClientRect().top < input.getBoundingClientRect().bottom ||
          alert.getBoundingClientRect().bottom >
            alert.nextElementSibling.getBoundingClientRect().top
        )
          throw Error('Sign-in error is muted or overlaps the form');
      }
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
        input,
        zh ? 'https://antigravity.google/oauth-callback?code=mock&state=fixture' : '4/mock',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
      (await auth(zh ? '提交完成登录' : 'Submit to finish sign-in')).click();
      await waitFor(
        () => finish && inspector().includes(zh ? '正在验证登录' : 'Verifying sign-in'),
      );
      const before = scanRequests.length;
      finish();
      await waitFor(() => {
        const reads = scanRequests.slice(before);
        return reads.includes('installation/antigravity') && reads.includes('profiles/antigravity');
      });
      await waitFor(() => inspector().includes(zh ? 'CLI 已登录' : 'CLI signed in'));
    };
    await signIn(false);
    await waitFor(
      () => text().includes('CLI signed in') && text().includes('Model response not tested'),
    );
    await changeLanguage('zh-CN');
    const enter = (value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field(), value);
      field().dispatchEvent(new Event('input', { bubbles: true }));
    };
    enter('test-secret');
    await changeLanguage('en');
    if (field().value !== 'test-secret') throw Error('Lost key draft on language switch');
    const action = (label) => button('.runtime-inspector .cr-gemini-form button', label);
    (await action('Verify and save')).click();
    await waitFor(
      () =>
        text().includes('API key verified') &&
        text().includes('test••••cret') &&
        field()?.value === '',
    );
    await waitFor(() => text().includes('Could not load API key settings'));
    if (!text().includes('test••••cret') || !field())
      throw Error('Lost setup after failed refresh');
    enter('invalid');
    (await action('Verify and save')).click();
    await waitFor(
      () => text().includes('Your saved key was kept.') && text().includes('test••••cret'),
    );
    await changeLanguage('zh-CN');
    await waitFor(() => text().includes('密钥已验证') && text().includes('已保留原密钥'));
    (await action('清除密钥')).click();
    await waitFor(
      () => text().includes('已清除已保存的 Gemini API Key') && !text().includes('test••••cret'),
    );

    (await auth('检查登录')).click();
    await waitFor(() => inspector().includes('请检查网络'));
    if (/登录 Antigravity|agy acp --login|复制登录命令/.test(inspector()))
      throw Error('Remote network failure prompted login');
    (await auth('检查登录')).click();
    await waitFor(() => inspector().includes('CLI 未登录或凭据已过期'));
    (await auth('复制登录命令')).click();
    await waitFor(() => copied === 'remote-agy acp --login');
    (await auth('登录 Antigravity')).click();
    await button('.runtime-inspector a', '打开浏览器登录');
    (await auth('取消')).click();
    await waitFor(() => cancelled && !inspector().includes('打开浏览器登录'));
    await signIn(true);
    return;
  }
  const trigger = () => document.querySelector('.permission-trigger:not(:disabled)');
  const mode = (label) => button('.permission-menu [role="menuitemradio"]', label);
  (await waitFor(trigger)).click();
  (await mode('自动批准编辑')).click();
  await waitFor(
    () =>
      chat.permission === 'auto' && trigger()?.getAttribute('aria-label').includes('自动批准编辑'),
  );
  await changeLanguage('en');
  await waitFor(() => trigger()?.getAttribute('aria-label').includes('Accept edits'));
  trigger().click();
  (await mode('Full access')).click();
  const confirm = await mode('Select again to confirm');
  if (chat.permission !== 'auto') throw Error('Full access enabled without confirmation');
  confirm.click();
  await waitFor(
    () =>
      chat.permission === 'full' && trigger()?.getAttribute('aria-label').includes('Full access'),
  );
  trigger().click();
  (await mode('Request approval')).click();
  await waitFor(() => chat.permission === 'ask');
}
