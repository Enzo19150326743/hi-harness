import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeLanguage, t } from '../src/renderer/i18n/locale.js';
import { PluginsPanel } from '../src/renderer/pages/plugins/plugins.js';
import { usePluginUpdates } from '../src/renderer/pages/plugins/plugin-updates.js';
import { SettingsDialog } from '../src/renderer/pages/settings/settings.js';
import { SettingsDetailContext } from '../src/renderer/ui/components.js';
import { DesktopToastLayer } from '../src/renderer/ui/result-toast.js';
import { verifyLocalTrial } from './local-plugin-trial-acceptance.jsx';

const noop = () => {};
const activeForm = () => document.querySelector('.settings-form-dialog[open]');

function Session({ open = true, scope = 'test' }) {
  const pluginUpdates = usePluginUpdates(scope);
  return open ? (
    <SettingsDetailContext.Provider value={{ host: null, closeSettings: noop }}>
      <SettingsDialog
        page="plugins"
        onNavigate={noop}
        onClose={noop}
        extraPages={[]}
        storageSpaceAvailable={false}
        runtimeCountRef={noop}
        detailHostRef={noop}
      >
        <PluginsPanel key={scope} pluginUpdates={pluginUpdates} onConnections={noop} />
      </SettingsDialog>
    </SettingsDetailContext.Provider>
  ) : null;
}

function findButton(key, container = document) {
  return [...container.querySelectorAll('button')].find((b) => b.textContent === t(key));
}
async function click(key, container) {
  const button = findButton(key, container);
  if (!button || button.disabled) throw new Error('Unavailable button: ' + key);
  await act(async () => button.click());
}

const privateDetail = 'private fixture detail';
function expectToast(key, params, variant = 'danger') {
  const titles = [
    ...document.querySelectorAll(
      '[data-slot="toast"].toast--' + variant + ':not([data-exiting]) [data-slot="toast-title"]',
    ),
  ].map((el) => el.textContent);
  if (!titles.includes(t(key, params)) || document.body.textContent.includes(privateDetail))
    throw new Error(
      'Expected safe localized feedback for ' + key + ', received ' + titles.join(', '),
    );
}

function installBridge() {
  window.webkit = {
    messageHandlers: {
      hh: {
        async postMessage({ method, path, body }) {
          if (method !== 'chatRequest') throw new Error('Unexpected bridge method: ' + method);
          const response = await window.fetch('/hh-api' + path, { body: JSON.stringify(body) });
          const payload = await response.json();
          if (!response.ok) throw payload.error;
          return payload;
        },
      },
    },
  };
}

async function verify(language, nativeBridge) {
  window.__hhDesktopLanguage = language;
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();
  const name = '@fixture/sample';
  const requiredPermissions = ['hooks:listen', 'storage:intercept:events'];
  const posts = [];
  let installed;
  let failRefresh = true;
  let failure;
  let loseReply = false;
  let deny = false;
  let replaced = false;
  let pendingCommand;
  window.fetch = async (url, options) => {
    if (url === '/hh-api/v1/plugins')
      return Response.json({
        items: installed
          ? [
              {
                manifest: { id: 'sample', kind: 'extension', version: installed },
                state: 'enabled',
                removable: true,
                packageName: name,
                installationId: 'sample-' + installed,
              },
            ]
          : [],
      });
    if (url === '/hh-api/v1/plugins/update' && JSON.parse(options.body).checkOnly)
      return Response.json([]);
    if (url === '/hh-api/v1/plugins/catalog') {
      if (failRefresh) throw new Error(privateDetail);
      return Response.json(
        installed
          ? [
              {
                manifest: { id: 'sample', kind: 'extension', version: installed },
                removable: true,
                packageName: name,
              },
            ]
          : [],
      );
    }
    const body = JSON.parse(options.body);
    posts.push(body);
    if (pendingCommand) await pendingCommand.promise;
    if (url === '/hh-api/v1/plugins/install') {
      if (body.installationId !== null) throw new Error('Expected an absent installation');
      if (!body.reviewPermissions) throw new Error('Missing permission review');
      if (deny)
        return Response.json({ error: 'forbidden', message: privateDetail }, { status: 403 });
      if (failure) return Response.json({ state: 'failed', ...failure, message: privateDetail });
      if (!body.allow)
        return Response.json({ state: 'approval_required', version: '1.0.0', requiredPermissions });
      if (body.spec !== name + '@1.0.0')
        throw new Error('Install grant did not pin the reviewed version');
      installed = '1.0.0';
      if (loseReply) throw new Error(privateDetail);
      return Response.json({ name, version: installed, pluginId: 'sample', state: 'enabled' });
    }
    if (url === '/hh-api/v1/plugins/uninstall') {
      if (replaced) return Response.json({ error: 'conflict' }, { status: 409 });
      if (body.installationId !== 'sample-' + installed) throw new Error('Wrong uninstall target');
      const version = installed;
      installed = undefined;
      return Response.json({
        name,
        version,
        pluginId: 'sample',
        status: 'uninstalled',
        data: body.purge ? 'purged' : 'retained',
      });
    }
    if (url === '/hh-api/v1/plugins/update' && body.name === name) {
      if (body.installationId !== 'sample-' + installed) throw new Error('Wrong update target');
      const update = {
        name,
        currentVersion: installed,
        latestVersion: '2.0.0',
        pluginId: 'sample',
      };
      if (failure)
        return Response.json([{ ...update, status: 'failed', ...failure, message: privateDetail }]);
      if (!body.allow)
        return Response.json([
          { ...update, status: 'failed', error: 'approval_required', requiredPermissions },
        ]);
      if (body.version !== update.latestVersion)
        throw new Error('Update grant did not pin the reviewed version');
      installed = body.version;
      return Response.json([{ ...update, status: 'updated' }]);
    }
    throw new Error('Unexpected request: ' + url);
  };
  if (nativeBridge) installBridge();
  const root = createRoot(document.querySelector('#root'));
  async function requestInstall() {
    await click('plugins.install');
    const input = activeForm().querySelector('input');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('plugins.installSubmit', activeForm());
  }
  async function checkProgress(operation, run) {
    pendingCommand = Promise.withResolvers();
    try {
      await run();
      const installing = operation === 'install';
      const button = installing
        ? findButton('plugins.installing', activeForm())
        : findButton('plugins.update');
      if (
        !button?.disabled ||
        !button.querySelector('.hh-spinner') ||
        (!installing && button.getAttribute('aria-label') !== t('plugins.updating'))
      )
        throw new Error('Missing progress on the active ' + operation + ' button');
    } finally {
      await act(async () => pendingCommand.resolve());
      pendingCommand = undefined;
    }
    if (findButton('plugins.installing') || document.querySelector('button[aria-busy="true"]'))
      throw new Error('Progress did not clear after ' + operation);
  }
  function review(version) {
    const dialog = activeForm();
    if (
      !dialog?.textContent.includes(name + '@' + version) ||
      !dialog.textContent.includes(t('plugins.trustedCode')) ||
      JSON.stringify([...dialog.querySelectorAll('li')].map((li) => li.textContent)) !==
        JSON.stringify(requiredPermissions)
    )
      throw new Error('Review did not identify the exact package and requested permissions');
    return dialog;
  }
  async function uninstall(purge, cancel = false) {
    const before = posts.length;
    await click('plugins.uninstall');
    const dialog = activeForm();
    const checkbox = dialog.querySelector('input[type="checkbox"]');
    if (
      !checkbox ||
      checkbox.checked ||
      !dialog.textContent.includes(t('plugins.uninstallConfirm'))
    )
      throw new Error('Uninstall must retain plugin data by default');
    if (purge) {
      await act(async () => checkbox.click());
      if (!checkbox.checked || !dialog.textContent.includes(t('plugins.uninstallPurgeHelp')))
        throw new Error('Missing purge scope');
    }
    await click(cancel ? 'desktop.action.cancel' : 'plugins.confirmUninstall', dialog);
    const body = posts.at(-1);
    if (
      cancel
        ? posts.length !== before
        : posts.length !== before + 1 ||
          body.target !== 'sample' ||
          body.by !== 'id' ||
          body.purge !== purge ||
          installed
    )
      throw new Error('Uninstall must use the selected id and explicit purge choice');
    if (!cancel)
      expectToast(
        purge ? 'plugins.uninstallPurged' : 'plugins.uninstallRetained',
        { name: 'sample' },
        'default',
      );
  }
  async function retryRefresh() {
    if (!findButton('plugins.install')?.disabled || !findButton('plugins.trial.open')?.disabled)
      throw new Error('A stale plugin list must block further changes');
    const before = posts.length;
    failRefresh = false;
    await click('plugins.retryRefresh');
    if (posts.length !== before || findButton('plugins.retryRefresh'))
      throw new Error('Retry should refresh status without replaying a mutation');
  }
  try {
    await act(async () =>
      root.render(
        <>
          <Session />
          <DesktopToastLayer />
        </>,
      ),
    );
    expectToast('plugins.loadError');
    await retryRefresh();
    const header = document.querySelector('.settings-heading');
    const trial = findButton('plugins.trial.open', header);
    if (!trial || !findButton('plugins.install', header)) throw new Error('Missing plugin actions');
    trial.focus();
    await click('plugins.trial.open', header);
    if (!activeForm()?.textContent.includes(t('plugins.trial.directory')))
      throw new Error('Expected the local build picker');
    await click('desktop.action.cancel', activeForm());
    if (document.activeElement !== trial || activeForm())
      throw new Error('Closing the picker should return focus to the trial button');
    for (const operation of ['install', 'update']) {
      const request = operation === 'install' ? requestInstall : () => click('plugins.update');
      const version = operation === 'install' ? '1.0.0' : '2.0.0';
      await checkProgress(operation, request);
      const before = posts.length;
      if (posts.at(-1).allow) throw new Error('Request granted permissions before confirmation');
      await click('desktop.action.cancel', review(version));
      if (activeForm() || posts.length !== before)
        throw new Error('Cancel should dismiss the dialog without retrying');
      await request();
      failRefresh = operation === 'install';
      await checkProgress(operation, () =>
        click(
          operation === 'install' ? 'plugins.installGrantSubmit' : 'plugins.updateGrantSubmit',
          review(version),
        ),
      );
      if (
        installed !== version ||
        posts.length !== before + 2 ||
        JSON.stringify(posts.at(-1).allow) !== JSON.stringify(requiredPermissions) ||
        activeForm()
      )
        throw new Error('Confirmation should apply the displayed permissions exactly once');
      if (failRefresh) {
        expectToast('plugins.installSuccess', { name, version }, 'default');
        expectToast('plugins.refreshError');
        await retryRefresh();
      }
    }
    const mismatch = {
      error: 'incompatible_runtime',
      requiredRuntimeApi: '^2',
      runtimeApiVersion: '1.0.0',
    };
    const params = {
      name,
      required: mismatch.requiredRuntimeApi,
      current: mismatch.runtimeApiVersion,
    };
    for (const [result, key] of [
      [mismatch, 'plugins.incompatibleRuntime'],
      [{ error: 'check_failed' }, 'plugins.checkFailed'],
      [{ error: 'update_failed', reason: 'activation_failed' }, 'plugins.activationFailed'],
      [{ error: 'restore_failed' }, 'plugins.restoreFailed'],
    ]) {
      failure = result;
      failRefresh = result.error === 'restore_failed';
      await click('plugins.update');
      expectToast(key, params);
      if (failRefresh) {
        expectToast('plugins.refreshError');
        if (!findButton('plugins.update')?.disabled || !findButton('plugins.uninstall')?.disabled)
          throw new Error('A stale list still allows changes');
        await retryRefresh();
      }
    }
    await uninstall(true, true);
    replaced = true;
    await click('plugins.uninstall');
    await click('plugins.confirmUninstall', activeForm());
    expectToast('plugins.installationChanged');
    if (!installed || activeForm()) throw new Error('Discard stale confirmation and refresh');
    replaced = false;
    await uninstall(false);
    for (const [result, key] of [
      [mismatch, 'plugins.incompatibleInstall'],
      [{ error: 'download_failed' }, 'plugins.downloadFailed'],
      [{ error: 'invalid_package' }, 'plugins.invalidPackage'],
      [{ error: 'conflict' }, 'plugins.packageConflict'],
    ]) {
      failure = result;
      await requestInstall();
      expectToast(key, params);
      await click('desktop.action.cancel', activeForm());
    }
    failure = undefined;
    await requestInstall();
    deny = true;
    await click('plugins.installGrantSubmit', review('1.0.0'));
    expectToast('plugins.permissionDenied');
    if (activeForm() || installed) throw new Error('A denied grant must close the review');
    deny = false;
    await requestInstall();
    loseReply = true;
    await click('plugins.installGrantSubmit', review('1.0.0'));
    expectToast('plugins.actionUnconfirmed');
    if (activeForm() || !findButton('plugins.uninstall'))
      throw new Error('Reconcile a lost install reply before allowing a retry');
    await uninstall(true);
  } finally {
    await act(async () => root.unmount());
    if (nativeBridge) delete window.webkit;
  }
}

async function verifyManagement(nativeBridge) {
  const ok = (payload) => ({ ok: true, json: async () => structuredClone(payload) });
  const name = '@fixture/sample';
  const permission = 'storage:intercept:events';
  const sample = {
    installationId: 'sample-id',
    manifest: { id: 'sample', name: 'Sample', kind: 'extension', version: '2.0.0' },
    packageName: name,
    removable: true,
    configurationSource: 'runtime',
    state: 'enabled',
    desiredEnabled: true,
    details: {
      author: 'Fixture Author',
      runtimeApi: '^1.0.0',
      history: ['1.0.0'],
      permissions: [permission, 'hooks:listen'],
      revoked: [],
      addedPermissions: [permission],
      removedPermissions: ['channel:register'],
      activationMs: 0,
      diagnostics: [
        { at: '2026-12-12T00:00:00Z', event: 'error', code: 'hook_failed', message: privateDetail },
      ],
    },
  };
  const builtin = {
    manifest: {
      id: 'bundled',
      kind: 'extension',
      version: '1.0.0',
      capabilities: ['hooks:listen'],
    },
  };
  const trial = {
    installationId: 'trial-id',
    manifest: { id: 'trial', kind: 'extension', version: '3.0.0' },
    configurationSource: 'runtime',
    state: 'enabled',
    developmentTrial: { removable: true },
  };
  let items = [sample, trial];
  const writes = [];
  let checks = 0,
    canManage = true,
    failRefresh = false,
    loseReply = false;
  window.fetch = async (url, options) => {
    if (url === '/hh-api/v1/plugins') return ok({ items });
    if (url === '/hh-api/v1/plugins/catalog') {
      if (failRefresh) throw new Error(privateDetail);
      return ok([...items, builtin]);
    }
    // The plugin API also works on a Runtime without the optional harness installer.
    if (url === '/hh-api/v1/harness-installations')
      return Response.json({ error: 'not_found' }, { status: 404 });
    const body = JSON.parse(options.body);
    if (
      url === '/hh-api/v1/plugins/update' &&
      body.checkOnly === true &&
      Object.keys(body).length === 1
    ) {
      if (!canManage) return Response.json({ error: 'forbidden' }, { status: 403 });
      checks++;
      return ok([
        {
          name,
          pluginId: 'sample',
          currentVersion: sample.manifest.version,
          latestVersion: '2.1.0',
          status: 'available',
        },
      ]);
    }
    writes.push(body);
    if (url === '/hh-api/v1/plugins/sample/config') {
      if (body.installationId !== sample.installationId)
        return Response.json({ error: 'conflict' }, { status: 409 });
      sample.config = body.config;
      return ok(sample);
    }
    if (url === '/hh-api/v1/plugins/sample/enable' || url === '/hh-api/v1/plugins/sample/disable') {
      if (body.installationId !== sample.installationId) throw new Error('Wrong toggle target');
      sample.desiredEnabled = url.endsWith('/enable');
      sample.state = sample.desiredEnabled ? 'enabled' : 'registered';
      return ok(sample);
    }
    if (body.installationId !== (body.trialId ? 'trial-id' : 'sample-id'))
      throw new Error('Missing selected installation');
    if (url === '/hh-api/v1/plugins/update' && body.reapprove === 'sample') {
      if (body.permissions.length !== 1 || body.permissions[0] !== permission)
        throw new Error('Unexpected reapproval');
      sample.details.revoked = [];
      if (loseReply) throw new Error(privateDetail);
      return ok(sample);
    }
    if (url === '/hh-api/v1/plugins/update' && body.revoke === 'sample') {
      sample.details.revoked = body.permissions;
      sample.state = 'registered';
      sample.desiredEnabled = false;
      return ok(sample);
    }
    if (url === '/hh-api/v1/plugins/install' && body.reviewPermissions) {
      if (!body.rollback) throw new Error('Reapproval must never install');
      const version = '1.0.0';
      if (body.spec !== name + '@' + version) throw new Error('Unexpected package');
      if (!body.allow)
        return ok({ state: 'approval_required', version, requiredPermissions: [permission] });
      if (body.allow.length !== 1 || body.allow[0] !== permission)
        throw new Error('Unexpected grant');
      sample.manifest.version = version;
      sample.details.revoked = [];
      if (loseReply) throw new Error(privateDetail);
      return ok({
        name,
        pluginId: 'sample',
        version,
        state: body.rollback ? 'disabled' : 'enabled',
      });
    }
    if (url === '/hh-api/v1/plugins/uninstall' && body.trialId === 'trial') {
      items = [sample];
      return ok({});
    }
    throw new Error('Unexpected request: ' + url);
  };
  if (nativeBridge) installBridge();
  const root = createRoot(document.querySelector('#root'));
  const dialog = activeForm;
  const rows = () => document.querySelectorAll('.plugin-list > li');
  const hint = () => document.querySelector('.plugin-update-hint');
  const render = (open = true, scope = 'target') =>
    act(async () =>
      root.render(
        <>
          <Session open={open} scope={scope} />
          <DesktopToastLayer />
        </>,
      ),
    );
  const close = () =>
    act(async () => dialog().dispatchEvent(new Event('cancel', { cancelable: true })));
  let timer;
  const originalSetTimeout = window.setTimeout;
  window.setTimeout = (fn, delay, ...args) => {
    if (delay === 86400000) timer = fn;
    return originalSetTimeout(fn, delay, ...args);
  };
  try {
    await render();
    if (
      checks !== 1 ||
      writes.length ||
      hint()?.textContent !== t('plugins.updateAvailable', { version: '2.1.0' })
    )
      throw new Error('Check for updates without installing');
    await render(false);
    await act(async () => timer());
    await render();
    if (checks !== 2 || writes.length || !hint())
      throw new Error('Daily checks continue across panel close and reopen');
    await click('plugins.details', rows()[2]);
    if (
      !dialog().textContent.includes(t('plugins.sourceBundled')) ||
      findButton('plugins.revoke', dialog()) ||
      findButton('plugins.rollback', dialog())
    )
      throw new Error('Built-in plugins have read-only details');
    await close();
    await click('plugins.details', rows()[0]);
    for (const text of [
      name,
      'Fixture Author',
      '^1.0.0',
      '2.0.0',
      t('plugins.milliseconds', { value: 0 }),
      t('plugins.log.hook'),
      t('plugins.permissionsAdded', { values: permission }),
      t('plugins.permissionsRemoved', { values: 'channel:register' }),
    ]) {
      if (
        !dialog()?.textContent.includes(text) ||
        document.body.textContent.includes(privateDetail)
      )
        throw new Error('Missing or unsafe details for ' + text);
    }
    await click('plugins.revoke', dialog());
    if (!dialog().textContent.includes(permission)) throw new Error('Review scoped permission');
    await click('desktop.action.cancel', dialog());
    await click('plugins.rollback', dialog());
    if (!dialog().textContent.includes('1.0.0')) throw new Error('Identify rollback target');
    await click('desktop.action.cancel', dialog());
    if (writes.length) throw new Error('Do not mutate on cancel');
    await click('plugins.revoke', dialog());
    failRefresh = true;
    await click('plugins.confirmRevoke', dialog());
    if (!findButton('plugins.update').disabled || writes.length !== 1)
      throw new Error('Block writes after failed refresh');
    failRefresh = false;
    await click('plugins.retryRefresh');
    if (
      writes.length !== 1 ||
      findButton('plugins.enable', rows()[0]) ||
      !findButton('plugins.reapprove', rows()[0])
    )
      throw new Error('Refresh must not replay revoke or allow enabling with revoked access');
    await click('plugins.details', rows()[0]);
    if (!dialog().textContent.includes(t('plugins.permissionRevoked')))
      throw new Error('Show revoked permission');
    await click('plugins.reapprove', dialog());
    if (writes.length !== 1 || !dialog().textContent.includes(permission))
      throw new Error('Reapprove the current version explicitly');
    loseReply = true;
    await click('plugins.reapproveGrantSubmit', dialog());
    expectToast('plugins.actionUnconfirmed');
    loseReply = false;
    if (writes.length !== 2 || !writes.at(-1).reapprove || sample.details.revoked.length)
      throw new Error('Reconcile lost reapproval without retry');
    await click('plugins.details', rows()[0]);
    await click('plugins.rollback', dialog());
    await click('plugins.confirmRollback', dialog());
    if (
      !writes.at(-1).rollback ||
      writes.at(-1).allow ||
      !dialog().textContent.includes(name + '@1.0.0')
    )
      throw new Error('Review version-specific rollback grants');
    await click('plugins.rollbackGrantSubmit', dialog());
    expectToast('plugins.rollbackDisabled', { name, version: '1.0.0' }, 'default');
    if (
      writes.length !== 4 ||
      !writes.at(-1).rollback ||
      hint() ||
      !rows()[0].textContent.includes('1.0.0')
    )
      throw new Error('Clear obsolete update hint and refresh after rollback');
    await click('plugins.stopTrial', rows()[1]);
    await click('plugins.stopTrial', dialog());
    if (writes.length !== 5 || writes.at(-1).trialId !== 'trial' || findButton('plugins.stopTrial'))
      throw new Error('Stop only the selected local trial');
    canManage = false;
    await render(true, 'unauthorized');
    if (checks !== 2 || hint() || document.body.textContent.includes(t('plugins.autoCheckFailed')))
      throw new Error('Do not show stale hints or network warnings on a denied check');
    canManage = true;
    await render(true, 'new');
    if (checks !== 3 || !hint()) throw new Error('New account needs its own update check');
    items = [];
    await render(false, 'new');
    await render(true, 'new');
    items = [sample];
    await render(false, 'new');
    await render(true, 'new');
    if (checks !== 3 || hint())
      throw new Error('A reinstallation must not inherit an obsolete update hint');
    items = [];
    await render(true, 'empty');
    if (checks !== 3 || writes.length !== 5)
      throw new Error('Skip update checks for empty profiles');
    sample.config = { marker: 'original' };
    items = [sample];
    await render(true, 'editor');
    await click('plugins.enable', rows()[0]);
    await click('plugins.disable', rows()[0]);
    await click('plugins.configure', rows()[0]);
    sample.installationId = 'replacement-id';
    sample.config = { marker: 'replacement' };
    await click('plugins.saveConfig', dialog());
    expectToast('plugins.installationChanged');
    if (
      dialog() ||
      writes.at(-1).installationId !== 'sample-id' ||
      writes.at(-1).config.marker !== 'original' ||
      sample.config.marker !== 'replacement'
    )
      throw new Error('Do not reuse an editor after the selected package changes');
    await click('plugins.configure', rows()[0]);
    await click('plugins.saveConfig', dialog());
    if (
      dialog() ||
      writes.at(-1).installationId !== 'replacement-id' ||
      sample.config.marker !== 'replacement'
    )
      throw new Error('Reopen configuration with the latest installation and draft');
  } finally {
    window.setTimeout = originalSetTimeout;
    await act(async () => root.unmount());
    if (nativeBridge) delete window.webkit;
  }
}

window.IS_REACT_ACT_ENVIRONMENT = true;
for (const language of ['zh-CN', 'en']) {
  await verify(language, false);
  await verifyLocalTrial();
  await verifyManagement(false);
  await verify(language, true);
  await verifyManagement(true);
}
document.documentElement.dataset.verification = 'passed';
