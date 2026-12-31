import { client } from '../src/renderer/host/chat-client.js';

const kind = 'kimi';
const profileId = 'kimi';
const DOCS_URL = 'https://moonshotai.github.io/kimi-code/en/guides/getting-started.html';
const ICON_URL = './source-kimi.svg';
const alpha = {
  id: 'alpha',
  name: 'Alpha Model',
  source: 'native',
  reasoningEfforts: ['low', 'high', 'max'],
  defaultReasoningEffort: 'high',
};
const beta = {
  id: 'beta',
  name: 'Beta Model',
  source: 'native',
  reasoningEfforts: ['on', 'off'],
  defaultReasoningEffort: 'off',
};

let chat;
let selection;
let emitSnapshot;
let kimiInstalled = false;
let kimiSignedIn = false;
let kimiLoginPending = false;
let kimiLoginRegion = 'mainland-cn';
let installCalls = 0;
let startLoginCalls = 0;
let lastStartRegion;
let cancelLoginCalls = 0;
let holdLogin = false;
let releaseLogin;

export function isKimiAcceptance(screen, mode) {
  return (
    screen === 'kimi-chat' ||
    mode === 'kimi-only' ||
    mode === 'kimi-missing' ||
    mode === 'kimi-auth'
  );
}

export function configureKimi(screen, mode) {
  kimiInstalled = mode !== 'kimi-missing';
  kimiSignedIn = screen === 'kimi-chat' || mode === 'kimi-only';
  kimiLoginPending = false;
  kimiLoginRegion = 'mainland-cn';
  installCalls = 0;
  startLoginCalls = 0;
  lastStartRegion = undefined;
  cancelLoginCalls = 0;

  const kimiProfile = () => {
    const ready = kimiInstalled && kimiSignedIn;
    const unavailableReason = !kimiInstalled
      ? 'No usable Kimi Code CLI installation was found'
      : !kimiSignedIn
        ? 'Kimi Code CLI authentication required (model_authorization_failed). Run `kimi login` on the Runtime host and verify your subscription or account access.'
        : undefined;
    return {
      kind,
      profileId,
      hostId: 'local',
      availability: ready ? 'ready' : 'unavailable',
      ...(unavailableReason ? { unavailableReason } : {}),
    };
  };

  const setupStatus = () => {
    const code = kimiLoginRegion === 'global' ? 'GLOB-1234' : 'ABCD-EFGH';
    const host = kimiLoginRegion === 'global' ? 'auth.kimi.ai' : 'auth.kimi.com';
    return {
      kind,
      installed: kimiInstalled,
      providerConfigured: kimiSignedIn,
      actionPending: kimiLoginPending,
      modelReady: kimiInstalled && kimiSignedIn,
      host: 'local-mac',
      user: 'tester',
      region: kimiLoginRegion,
      commandHint: kimiLoginRegion === 'global' ? 'kimi login --region global' : 'kimi login',
      ...(kimiLoginPending
        ? {
            verificationUrl: `https://${host}/activate?user_code=${code}`,
            userCode: code,
          }
        : {}),
      canManage: true,
      localRuntime: true,
    };
  };

  if (screen === 'kimi-chat') {
    chat = {
      conversationId: 'kimi-chat-fixture',
      kind,
      profileId,
      purpose: 'main',
      model: { id: alpha.id, reasoningEffort: 'high' },
      permission: 'ask',
      messages: [],
      events: [],
      runs: [],
      status: 'succeeded',
      canSend: true,
    };
    Object.assign(client, {
      profiles: async (requestedKind, view) =>
        requestedKind === kind || view === 'selection' ? [kimiProfile()] : [],
      models: async (id) => (id === profileId ? [alpha, beta] : []),
      harnessInstallations: async () => ({
        canManage: true,
        codex: false,
        pi: false,
        openclaw: false,
        opencode: false,
        'claude-code': false,
        antigravity: false,
        gemini: false,
        'qwen-code': false,
        trae: false,
        workbuddy: false,
        dsh: false,
        kimi: true,
        kimiLoginCommand: 'kimi login',
      }),
      watch: (_id, options) => {
        emitSnapshot = options?.onSnapshot;
        return { close() {}, refresh() {} };
      },
      get: async () => chat,
      selectRuntime: async (id, input) => {
        if (id !== chat.conversationId || input.profileId !== profileId) {
          throw Error('Unexpected Kimi conversation selection');
        }
        selection = input.model;
        return (chat = { ...chat, model: selection });
      },
    });
    return chat;
  }

  Object.assign(client, {
    profiles: async (requestedKind, view) => {
      if (requestedKind === kind) return [kimiProfile()];
      if (view === 'selection') return kimiInstalled && kimiSignedIn ? [kimiProfile()] : [];
      return [];
    },
    models: async (id) => (id === profileId && kimiInstalled && kimiSignedIn ? [alpha, beta] : []),
    harnessInstallProgress: async () =>
      mode === 'kimi-only'
        ? [
            {
              kind: 'dsh',
              attemptId: 'other-runtime',
              phase: 'downloading',
              download: {
                totalKind: 'estimated',
                receivedBytes: 500,
                totalBytes: 1000,
                bytesPerSecond: 100,
              },
            },
          ]
        : [],
    harnessInstallations: async () => ({
      canManage: true,
      codex: false,
      pi: false,
      openclaw: false,
      opencode: false,
      'claude-code': false,
      antigravity: false,
      gemini: false,
      'qwen-code': false,
      trae: false,
      workbuddy: false,
      dsh: false,
      kimi: kimiInstalled,
      ...(kimiInstalled ? { kimiLoginCommand: 'kimi login' } : {}),
      installPlans: {
        kimi: { version: '2.11.0', estimatedBytes: 61_957_754 },
      },
    }),
    harnessInstallation: async (requestedKind) => ({
      canManage: true,
      ...(requestedKind === kind
        ? {
            kimi: kimiInstalled,
            ...(kimiInstalled ? { kimiLoginCommand: 'kimi login' } : {}),
          }
        : {}),
    }),
    installHarness: async (requestedKind) => {
      if (requestedKind !== kind) throw Error('Unexpected install kind: ' + requestedKind);
      installCalls += 1;
      kimiInstalled = true;
      kimiSignedIn = false;
      return { version: '2.11.0' };
    },
    harnessSetupStatus: async (requestedKind) => {
      if (requestedKind !== kind) throw Error('Unexpected setup kind: ' + requestedKind);
      return setupStatus();
    },
    startKimiLogin: async (options) => {
      startLoginCalls += 1;
      lastStartRegion = options?.region ?? 'mainland-cn';
      kimiLoginRegion = lastStartRegion;
      kimiLoginPending = true;
      const result = { status: 'started', setup: setupStatus() };
      if (holdLogin) {
        holdLogin = false;
        await new Promise((resolve) => {
          releaseLogin = resolve;
        });
      }
      return result;
    },
    cancelKimiLogin: async () => {
      cancelLoginCalls += 1;
      kimiLoginPending = false;
      return { status: 'cancelled', setup: setupStatus() };
    },
  });
  return null;
}

export async function verifyKimi(screen, mode, waitFor, changeLanguage, releaseSwitch) {
  const text = () => document.body.innerText;
  const findByText = (selector, label) =>
    [...document.querySelectorAll(selector)].find((el) => el.textContent.includes(label));
  const assertDedicatedKimiIcon = (container) => {
    const img = container?.querySelector(`img[src="${ICON_URL}"]`);
    if (!img) throw Error('Expected dedicated Kimi icon in container');
  };
  const assertCompactRegionSelector = (container) => {
    const row = container?.querySelector('.cr-kimi-region');
    if (!row || row.classList.contains('cr-row')) {
      throw Error('Expected Kimi region row without stretched cr-row class');
    }
    const group = row.querySelector('.cr-kimi-region-options');
    const buttons = [...(group?.querySelectorAll('.cr-kimi-region-btn') ?? [])];
    if (buttons.length !== 2) throw Error('Expected two Kimi region buttons');
    if (buttons.some((button) => !button.hasAttribute('aria-pressed'))) {
      throw Error('Expected aria-pressed on Kimi region buttons');
    }
    // desktop-locale-switch.platform.test.mjs loads the bundle without stylesheets.
    if (getComputedStyle(group).display === 'block') return;
    const first = buttons[0].getBoundingClientRect();
    const second = buttons[1].getBoundingClientRect();
    const groupRect = group.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const sameRow = Math.abs(first.top - second.top) < 4;
    if (sameRow && second.left - first.right > 20) {
      throw Error(
        `Kimi region buttons are stretched apart (${Math.round(second.left - first.right)}px gap)`,
      );
    }
    if (containerRect.width > 0 && groupRect.width >= containerRect.width - 4) {
      throw Error(
        `Kimi region selector spans full width (${Math.round(groupRect.width)}px / ${Math.round(containerRect.width)}px)`,
      );
    }
  };
  const isDisclosureContentExpanded = (el) => {
    const content = el?.closest('[data-slot="disclosure-content"]');
    return Boolean(
      content &&
        content.getAttribute('data-expanded') === 'true' &&
        content.getAttribute('aria-hidden') !== 'true',
    );
  };

  if (screen === 'onboarding' && mode === 'kimi-missing') {
    const row = () => document.querySelector('.gd-item[data-id="kimi"]');
    const status = () => row()?.querySelector('.gd-model')?.textContent;
    await waitFor(() => row()?.dataset.state === 'missing' && status() === '62 MB');
    assertDedicatedKimiIcon(row());
    if (row().querySelector('input[type="radio"]:enabled')) {
      throw Error('Missing Kimi must not be selectable');
    }
    const zhInstall = await waitFor(() => row()?.querySelector('.gd-action'));
    if (zhInstall.textContent !== '安装') throw Error('Expected Chinese Install button');
    await changeLanguage('en');
    const enInstall = await waitFor(() => row()?.querySelector('.gd-action'));
    if (enInstall.textContent !== 'Install') throw Error('Expected English Install button');
    enInstall.click();
    await waitFor(
      () =>
        installCalls === 1 &&
        row()?.dataset.open === 'true' &&
        status() === 'Needs sign-in' &&
        row()?.textContent.includes('kimi login'),
    );
    const signInButton = await waitFor(() =>
      findByText('.gd-item[data-id="kimi"] button', 'Sign in to Kimi'),
    );
    signInButton.click();
    await waitFor(
      () =>
        startLoginCalls === 1 && row()?.textContent.includes('Continue sign-in in your browser'),
    );
    kimiLoginPending = false;
    kimiSignedIn = true;
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => row()?.querySelector('input[type="radio"]:enabled'));
    return;
  }

  if (screen === 'onboarding' && mode === 'kimi-auth') {
    const row = () => document.querySelector('.gd-item[data-id="kimi"]');
    const status = () => row()?.querySelector('.gd-model')?.textContent;
    await waitFor(() => status() === '需登录');
    assertDedicatedKimiIcon(row());
    if (row().querySelector('input[type="radio"]:enabled'))
      throw Error('Signed-out Kimi is selectable');
    (await waitFor(() => row()?.querySelector('.gd-action'))).click();
    const loginButton = await waitFor(() =>
      findByText('.gd-item[data-id="kimi"] button', '登录 Kimi'),
    );
    if (!row()?.textContent.includes('kimi login'))
      throw Error('Missing fallback kimi login command');
    // Reopen and start a new login before the old request responds.
    holdLogin = true;
    loginButton.click();
    await waitFor(() => releaseLogin);
    row().querySelector('.gd-action').click();
    await waitFor(() => cancelLoginCalls === 1);
    row().querySelector('.gd-action').click();
    await changeLanguage('en');
    await waitFor(() => status() === 'Needs sign-in');
    const enLoginButton = await waitFor(() =>
      findByText('.gd-item[data-id="kimi"] button', 'Sign in to Kimi'),
    );
    enLoginButton.click();
    await waitFor(
      () =>
        startLoginCalls === 2 && row()?.textContent.includes('Continue sign-in in your browser'),
    );
    releaseLogin();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (cancelLoginCalls !== 1 || !kimiLoginPending)
      throw Error('Late response cancelled the new login');
    // Complete browser OAuth and verify immediate refresh without restart.
    kimiLoginPending = false;
    kimiSignedIn = true;
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => row()?.querySelector('input[type="radio"]:enabled'));
    return;
  }

  if (screen === 'onboarding' && mode === 'kimi-only') {
    const findKimiRadio = () =>
      document.querySelector('.gd-item[data-id="kimi"] input[type="radio"]:enabled');
    const radio = await waitFor(findKimiRadio);
    if (document.querySelectorAll('input[name=guide-runtime]:enabled').length !== 1) {
      throw Error('Expected Kimi to be the only selectable runtime in onboarding');
    }
    const kimiRow = radio.closest('.gd-item') ?? radio;
    assertDedicatedKimiIcon(kimiRow);
    await waitFor(() =>
      document.querySelector('.gd-item[data-id="dsh"] [role=progressbar][aria-valuenow="50"]'),
    );
    if (kimiRow.querySelector('[role=progressbar]')) throw Error('DSH transfer leaked to Kimi');
    radio.click();
    await waitFor(() => findKimiRadio()?.checked);
    await changeLanguage('en');
    const enRadio = await waitFor(() => findKimiRadio());
    if (!enRadio.checked) {
      throw Error('Kimi selection was not preserved across language change');
    }
    assertDedicatedKimiIcon(enRadio.closest('.gd-item') ?? enRadio);
    return;
  }

  const findKimiEntry = () => document.querySelector('.rt-row[data-runtime="kimi"]');
  const findKimiRow = () => findKimiEntry()?.querySelector('.settings-list-row');
  const inspector = () => document.querySelector('.runtime-inspector[data-kind="kimi"]');
  if (screen === 'runtime') {
    assertDedicatedKimiIcon(await waitFor(findKimiEntry));
  }

  if (screen === 'runtime' && mode === 'kimi-only') {
    const selector = () => document.querySelector('.runtime-toolbar .ui-select');
    const enter = (el) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    await waitFor(() => findKimiEntry()?.dataset.ready === 'true');
    await waitFor(() =>
      document.querySelector('.rt-row[data-runtime="dsh"] [role=progressbar][aria-valuenow="50"]'),
    );
    if (findKimiEntry().querySelector('[role=progressbar]'))
      throw Error('DSH transfer leaked to Kimi');
    enter(await waitFor(selector));
    enter(await waitFor(() => findByText('[role=option]', 'Kimi Code CLI')));
    await waitFor(() => releaseSwitch && releaseSwitch());
    await waitFor(() => selector()?.textContent.includes('Kimi Code CLI'));
    await changeLanguage('en');
    await waitFor(() => selector()?.textContent.includes('Kimi Code CLI'));
    (await waitFor(findKimiRow)).click();
    await waitFor(() =>
      inspector()?.querySelector('.rt-identity .ready')?.textContent.includes('Available'),
    );
    const drawer = await waitFor(inspector);
    assertDedicatedKimiIcon(drawer);
    // Post-login card starts collapsed to keep the inspector compact.
    const trigger = await waitFor(() => drawer.querySelector('.cr-kimi-signed .cr-navigation'));
    await waitFor(
      () =>
        trigger.textContent.includes('Kimi account') &&
        trigger.textContent.includes('Signed in · Mainland China (kimi.com)') &&
        trigger.textContent.includes('Manage'),
    );
    if (trigger.getAttribute('aria-expanded') !== 'false') {
      throw Error('Expected signed-in Kimi card to start collapsed');
    }
    const commandContent = drawer
      .querySelector('.cr-kimi-command')
      ?.closest('[data-slot="disclosure-content"]');
    if (!commandContent || commandContent.getAttribute('data-expanded') === 'true') {
      throw Error('Expected Kimi command disclosure content to be collapsed');
    }
    if (commandContent.getAttribute('aria-hidden') !== 'true' && !commandContent.inert) {
      throw Error('Expected collapsed Kimi command disclosure content to be hidden');
    }
    if (isDisclosureContentExpanded(drawer.querySelector('.cr-kimi-note'))) {
      throw Error('Expected Kimi caveat note to be hidden while collapsed');
    }
    trigger.click();
    await waitFor(() => trigger.getAttribute('aria-expanded') === 'true');
    await waitFor(() => isDisclosureContentExpanded(drawer.querySelector('.cr-kimi-command')));
    assertCompactRegionSelector(drawer.querySelector('.cr-kimi-signed-body'));
    if (!drawer.textContent.includes('Sign in again')) throw Error('Missing Sign in again button');
    if (!drawer.textContent.includes('kimi login')) throw Error('Missing kimi login command');
    if (!drawer.querySelector(`a[href="${DOCS_URL}"]`)) {
      throw Error('Missing Kimi getting-started documentation link');
    }
    if (!drawer.textContent.includes('Listing models does not confirm prompt access')) {
      throw Error('Missing model discovery caveat');
    }
    return;
  }

  if (screen === 'runtime' && mode === 'kimi-missing') {
    await waitFor(
      () =>
        findKimiEntry()?.textContent.includes('62.0 MB') &&
        findKimiEntry()?.textContent.includes('安装'),
    );
    (await waitFor(findKimiRow)).click();
    const drawer = await waitFor(inspector);
    assertDedicatedKimiIcon(drawer);
    await waitFor(
      () => drawer.textContent.includes('未安装') && drawer.textContent.includes('2.11.0'),
    );
    await changeLanguage('en');
    await waitFor(
      () =>
        inspector()?.textContent.includes('Install or reuse Kimi Code CLI') &&
        inspector()?.textContent.includes('62.0'),
    );
    const installButton = await waitFor(() =>
      inspector()?.querySelector('.rt-install .channel-connect:not(:disabled)'),
    );
    installButton.click();
    await waitFor(
      () =>
        installCalls === 1 &&
        text().includes('Kimi Code CLI is installed.') &&
        !text().includes('CLI CLI'),
    );
    const signInButton = await waitFor(() =>
      findByText('.runtime-inspector[data-kind="kimi"] button', 'Sign in to Kimi'),
    );
    signInButton.click();
    await waitFor(
      () =>
        startLoginCalls === 1 &&
        inspector()?.textContent.includes('Continue sign-in in your browser'),
    );
    kimiLoginPending = false;
    kimiSignedIn = true;
    window.dispatchEvent(new Event('focus'));
    await waitFor(() =>
      inspector()?.querySelector('.rt-identity .ready')?.textContent.includes('Available'),
    );
    return;
  }

  if (screen === 'runtime' && mode === 'kimi-auth') {
    (await waitFor(findKimiRow)).click();
    await waitFor(() => text().includes('需要登录或确认账号权限'));
    const drawer = await waitFor(inspector);
    assertDedicatedKimiIcon(drawer);
    if (drawer.querySelector('input[type="password"]')) {
      throw Error('Kimi must not request API keys');
    }
    if (!drawer.textContent.includes('kimi login')) throw Error('Missing kimi login guidance');
    if (!drawer.textContent.includes('成功列出模型不代表当前账号一定可以发起对话')) {
      throw Error('Missing Chinese model discovery caveat');
    }
    // Switch to global region (kimi.ai), verify command & device-code fallback URL + code, then cancel.
    assertCompactRegionSelector(drawer.querySelector('.cr-kimi-guidance'));
    const zhGlobal = await waitFor(() =>
      findByText('.runtime-inspector[data-kind="kimi"] button', '国际站（kimi.ai）'),
    );
    zhGlobal.click();
    await waitFor(() => inspector()?.textContent.includes('kimi login --region global'));

    const zhSignIn = await waitFor(() =>
      findByText('.runtime-inspector[data-kind="kimi"] button', '登录 Kimi'),
    );
    zhSignIn.click();
    await waitFor(
      () =>
        startLoginCalls === 1 &&
        lastStartRegion === 'global' &&
        inspector()?.textContent.includes('请在浏览器中完成登录') &&
        inspector()?.textContent.includes('GLOB-1234') &&
        inspector()?.querySelector('a[href="https://auth.kimi.ai/activate?user_code=GLOB-1234"]'),
    );
    const cancelBtn = await waitFor(() =>
      findByText('.runtime-inspector[data-kind="kimi"] button', '取消'),
    );
    cancelBtn.click();
    await waitFor(() => cancelLoginCalls === 1);

    // Closing the drawer while login is pending automatically cancels the background login process.
    const zhSignInAgain = await waitFor(() =>
      findByText('.runtime-inspector[data-kind="kimi"] button:not(:disabled)', '登录 Kimi'),
    );
    zhSignInAgain.click();
    await waitFor(() => startLoginCalls === 2 && inspector()?.textContent.includes('GLOB-1234'));
    (await waitFor(() => document.querySelector('.rt-return'))).click();
    await waitFor(() => !inspector() && cancelLoginCalls === 2);

    // Close before start resolves, then simulate a late "started" response.
    holdLogin = true;
    (await waitFor(findKimiRow)).click();
    (
      await waitFor(() =>
        findByText('.runtime-inspector[data-kind="kimi"] button:not(:disabled)', '登录 Kimi'),
      )
    ).click();
    await waitFor(() => releaseLogin);
    (await waitFor(() => document.querySelector('.rt-return'))).click();
    await waitFor(() => !inspector() && cancelLoginCalls === 3);
    releaseLogin();
    await waitFor(() => cancelLoginCalls === 4);

    // Reopen drawer, switch language to English, sign in on mainland-cn, and verify immediate refresh.
    (await waitFor(findKimiRow)).click();
    await waitFor(inspector);
    await changeLanguage('en');
    await waitFor(
      () =>
        text().includes('Kimi Code CLI requires sign-in or account access') &&
        text().includes('Copy command'),
    );
    const enCn = await waitFor(() =>
      findByText('.runtime-inspector[data-kind="kimi"] button', 'Mainland China (kimi.com)'),
    );
    assertCompactRegionSelector(inspector()?.querySelector('.cr-kimi-guidance'));
    enCn.click();
    const enSignIn = await waitFor(() =>
      findByText('.runtime-inspector[data-kind="kimi"] button', 'Sign in to Kimi'),
    );
    enSignIn.click();
    await waitFor(
      () =>
        startLoginCalls === 4 &&
        lastStartRegion === 'mainland-cn' &&
        inspector()?.textContent.includes('Continue sign-in in your browser') &&
        inspector()?.textContent.includes('ABCD-EFGH') &&
        inspector()?.querySelector('a[href="https://auth.kimi.com/activate?user_code=ABCD-EFGH"]'),
    );
    kimiLoginPending = false;
    kimiSignedIn = true;
    window.dispatchEvent(new Event('focus'));
    await waitFor(() =>
      inspector()?.querySelector('.rt-identity .ready')?.textContent.includes('Available'),
    );
    await waitFor(() => {
      const signedTrigger = inspector()?.querySelector('.cr-kimi-signed .cr-navigation');
      return signedTrigger && signedTrigger.getAttribute('aria-expanded') === 'false';
    });
    return;
  }

  if (screen === 'kimi-chat') {
    const picker = () =>
      document.querySelector('.composer-model .model-picker-trigger:not(:disabled)');
    const choice = (name) =>
      [...document.querySelectorAll('.model-picker-choice')].find((el) =>
        el.textContent.includes(name),
      );
    const levels = () => [
      ...document.querySelectorAll('.model-picker-levels button:not(:disabled)'),
    ];

    (await waitFor(() => picker()?.textContent.includes('Alpha Model') && picker())).click();
    (await waitFor(() => levels().find((el) => el.textContent.trim() === '最高'))).click();
    await waitFor(() => selection?.id === 'alpha' && selection.reasoningEffort === 'max');

    (await waitFor(() => choice('Beta Model'))).click();
    await waitFor(() => selection?.id === 'beta' && selection.reasoningEffort === 'off');
    await waitFor(
      () =>
        levels().some((el) => el.textContent.trim() === '关闭') &&
        levels().some((el) => el.textContent.trim() === '开启'),
    );
    levels()
      .find((el) => el.textContent.trim() === '开启')
      .click();
    await waitFor(() => selection?.id === 'beta' && selection.reasoningEffort === 'on');

    const panel = document.querySelector('.model-picker-panel');
    if (panel) panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await waitFor(() => !document.querySelector('.model-picker-panel'));

    const editor = () => document.querySelector('.reference-composer[contenteditable="true"]');
    const el = await waitFor(editor);
    const draft = 'Draft before locale switch';
    el.focus();
    el.textContent = draft;
    el.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: draft }),
    );
    await waitFor(
      () => editor()?.textContent === draft && editor()?.getAttribute('data-empty') === 'false',
    );

    await changeLanguage('en');
    await waitFor(
      () => picker()?.textContent.includes('Beta Model') && picker()?.textContent.includes('On'),
    );
    if (editor()?.textContent !== draft) throw Error('Composer draft was lost on language switch');

    if (typeof emitSnapshot !== 'function') throw Error('Chat watch callback was not registered');
    emitSnapshot({
      ...chat,
      runId: 'kimi-auth-run-1',
      status: 'failed',
      failureReason: 'model_authorization_failed',
    });
    await waitFor(
      () =>
        text().includes('Kimi Code CLI authorization failed') &&
        text().includes('kimi login') &&
        text().includes('Open runtime settings'),
    );
    await changeLanguage('zh-CN');
    await waitFor(
      () =>
        text().includes('Kimi Code CLI 授权失败') &&
        text().includes('kimi login') &&
        editor()?.textContent === draft,
    );
  }
}
