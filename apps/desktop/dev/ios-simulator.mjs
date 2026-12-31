import { execFile } from 'node:child_process';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';

const run = promisify(execFile);
const port = z.int().min(1024).max(65535);
const runnerSchema = z.strictObject({
  udid: z.uuid(),
  pid: z.int().positive(),
  port,
  mjpegPort: port,
});
const appId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/);
const target = { appId, windowId: z.int().positive() };
const activeApp = z.object({ bundleId: appId, pid: target.windowId });
const hostAppId = 'com.hiharness.mobile';
const coordinate = z.number().nonnegative().lt(65536);
const point = { ...target, x: coordinate, y: coordinate };
const path = { ...target, fromX: coordinate, fromY: coordinate, toX: coordinate, toY: coordinate };
const movementMs = z.int().min(100).max(2000);
const actionSchema = z.union([
  z.strictObject({ type: z.literal('status') }),
  z.strictObject({ type: z.literal('release') }),
  z.strictObject({ type: z.literal('apps') }),
  z.strictObject({ type: z.literal('open'), appId }),
  z.strictObject({ type: z.literal('windows'), appId: appId.optional() }),
  z.strictObject({ type: z.literal('observe') }),
  z.strictObject({ type: z.literal('observe'), ...target }),
  z.strictObject({ type: z.literal('click'), ...point }),
  z.strictObject({ type: z.literal('double_click'), ...point }),
  z.strictObject({
    type: z.literal('long_press'),
    ...point,
    durationMs: z.int().min(500).max(2000).default(800),
  }),
  z.strictObject({ type: z.literal('swipe'), ...path, durationMs: movementMs.default(300) }),
  z.strictObject({ type: z.literal('drag'), ...path, durationMs: movementMs.default(600) }),
  z.strictObject({ type: z.literal('key'), key: z.literal('home') }),
  z.strictObject({ type: z.literal('key'), ...target, key: z.string().min(1).max(16) }),
  z.strictObject({ type: z.literal('type'), ...target, text: z.string().min(1).max(1000) }),
]);

// simctl emits a property list, not JSON. Keep paths and container details local.
export async function decodeApps(plist, signal) {
  const result = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
    signal,
    timeout: 5000,
    maxBuffer: 8 * 1024 * 1024,
  });
  result.child.stdin.on('error', (error) => {
    if (error.code !== 'EPIPE') result.child.kill();
  });
  result.child.stdin.end(plist);
  const entries = Object.entries(JSON.parse((await result).stdout));
  return entries
    .flatMap(([id, info]) => {
      if (
        !appId.safeParse(id).success ||
        info.CFBundleIdentifier !== id ||
        info.SBAppTags?.includes('hidden')
      )
        return [];
      const name = [info.CFBundleDisplayName, info.CFBundleName, id].find(
        (value) => typeof value === 'string' && value.trim(),
      );
      return [{ appId: id, name: name.slice(0, 256) }];
    })
    .slice(0, 512);
}

export function verifyListeners(stdout, { pid, port, mjpegPort }) {
  const expected = ['p' + pid, 'n127.0.0.1:' + port, 'n127.0.0.1:' + mjpegPort];
  // On macOS, lsof includes file descriptors even when -F requests only PID and name.
  const lines = stdout
    .trim()
    .split('\n')
    .filter((line) => !/^f\d+$/.test(line));
  if (
    port === mjpegPort ||
    lines.length !== expected.length ||
    !expected.every((line) => lines.includes(line))
  ) {
    throw new Error('unexpected_wda_listeners');
  }
}

async function verifyRunner({ udid, port, mjpegPort, pid }, signal) {
  const options = { signal, timeout: 5000 };
  const { stdout } = await run(
    '/usr/sbin/lsof',
    ['-nP', '-a', '-p', String(pid), '-sTCP:LISTEN', '-Fpn', '-iTCP'],
    options,
  );
  verifyListeners(stdout, { pid, port, mjpegPort });
  const proc = await run('/bin/ps', ['-p', String(pid), '-o', 'comm='], options);
  if (
    !proc.stdout.includes('/Devices/' + udid + '/') ||
    !proc.stdout.trim().endsWith('/WebDriverAgentRunner-Runner.app/WebDriverAgentRunner-Runner')
  ) {
    throw new Error('unexpected_wda_process');
  }
}

// Keep the endpoint and routes local. Never forward a device-supplied URL, redirect or raw error.
async function wda(port, path, body, signal, method = body ? 'POST' : 'GET') {
  signal.throwIfAborted();
  const response = await new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        agent: false,
        method,
        signal,
        headers: { 'Content-Type': 'application/json' },
      },
      resolve,
    );
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
  const parts = [];
  let length = 0;
  for await (const chunk of response) {
    length += chunk.length;
    if (length > 8 * 1024 * 1024) throw new Error('wda_response_too_large');
    parts.push(chunk);
  }
  if (response.statusCode !== 200) throw new Error('wda_command_failed');
  const result = JSON.parse(Buffer.concat(parts).toString());
  if (!result || !Object.hasOwn(result, 'value')) throw new Error('invalid_wda_response');
  return result;
}

// Avoid resolving visibility and custom actions per node across the entire application.
const sourcePath =
  '/source?format=json&excluded_attributes=visible,accessible,nativeAccessibilityElement,focused,customActions,traits,minValue,maxValue,frame,nativeFrame,placeholderValue';

function describe(root, width, height) {
  let tree = '';
  function visit(node, depth) {
    if (tree.length >= 32000 || depth > 80) return;
    const { type, rect, name, label, value, isEnabled, isVisible } = node;
    if (
      isVisible !== '0' &&
      rect &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.x < width &&
      rect.y < height &&
      rect.x + rect.width > 0 &&
      rect.y + rect.height > 0
    ) {
      const text = [...new Set([label, name, value].filter(Boolean))]
        .join(' ')
        .replace(/\s+/g, ' ');
      if (text || type !== 'Other') {
        const bounds = [rect.x, rect.y, rect.width, rect.height].join(',');
        tree +=
          ' '.repeat(depth) +
          type +
          ' [' +
          bounds +
          '] ' +
          (isEnabled === '0' ? 'disabled ' : '') +
          text +
          '\n';
      }
    }
    for (const child of node.children ?? []) visit(child, depth + 1);
  }
  visit(root, 0);
  if (!tree) return '';
  return (
    'Screen bounds in points [x,y,width,height]. Nodes may be obscured. Check the screenshot.\n' +
    tree
  ).slice(0, 32000);
}

const keys = new Map([
  ['enter', '\n'],
  ['return', '\n'],
  ['backspace', '\b'],
  ['delete', '\b'],
  ['space', ' '],
]);
const failure = (error) => ({ ok: false, error });

// An iPhone exposes one foreground surface. Its live PID invalidates window IDs on app restart.
export function simulatorActions(listApps, request, restriction) {
  let observed;
  let apps;
  const allowed = (id) => !restriction || restriction.some((app) => app.appId === id);
  const installed = async (signal) => (await listApps(signal)).filter((app) => allowed(app.appId));
  return async (input, signal) => {
    const parsed = actionSchema.safeParse(input);
    if (!parsed.success) return failure('invalid_action');
    const action = parsed.data;
    const { type, appId, windowId } = action;
    if (type === 'status') return { ok: true, platform: 'ios' };
    if (type === 'release') {
      apps = observed = undefined;
      return { ok: true };
    }
    const call = (path, data) => request(path, data, signal);
    if ((await call('/wda/locked')) !== false) {
      observed = undefined;
      return failure('locked');
    }
    if (type === 'key' && !appId) {
      observed = undefined;
      await call('/wda/pressButton', { name: 'home' });
      return { ok: true };
    }
    if (type === 'apps') {
      observed = undefined;
      apps = await installed(signal);
      return { ok: true, apps };
    }
    if (type === 'open' || type === 'windows' || type === 'observe') observed = undefined;

    // System surfaces such as SpringBoard can be in front without a launchable app entry.
    async function foreground() {
      const result = activeApp.safeParse(await call('/wda/activeAppInfo'));
      if (!result.success || !allowed(result.data.bundleId)) return null;
      return { appId: result.data.bundleId, windowId: result.data.pid };
    }
    async function screenSize() {
      const { width, height } = (await call('/wda/screen')).screenSize;
      if (
        ![width, height].every((value) => Number.isFinite(value) && value > 0 && value <= 65536)
      ) {
        throw new Error('invalid_screen_geometry');
      }
      return { width, height };
    }
    if (type === 'open') {
      apps ??= await installed(signal);
      if (!apps.some((app) => app.appId === appId)) return failure('application_unavailable');
      await call('/wda/apps/launch', { bundleId: appId });
      // Launch can finish before SpringBoard transfers focus. Never replay the action.
      let current;
      for (let attempt = 0; attempt < 12; attempt++) {
        if (attempt) await sleep(150, undefined, { signal });
        current = await foreground();
        if (current?.appId === appId) return { ok: true };
      }
      return {
        ...failure('activation_failed'),
        foregroundAppId: current?.appId ?? null,
        windows: current ? [{ ...current, ...(await screenSize()) }] : [],
      };
    }
    const { width, height } = await screenSize();
    const current = await foreground();
    if (current?.appId === hostAppId || appId === hostAppId || (appId && !allowed(appId))) {
      observed = undefined;
      return failure('application_unavailable');
    }
    const matches = current && (!appId || appId === current.appId);
    if (type === 'windows') {
      return { ok: true, windows: matches ? [{ ...current, width, height }] : [] };
    }
    if (!matches || (windowId !== undefined && windowId !== current.windowId)) {
      observed = undefined;
      return failure('window_not_focused');
    }
    async function focused() {
      const latest = await foreground();
      return latest?.appId === current.appId && latest.windowId === current.windowId;
    }
    if (type === 'observe') {
      const tree = describe(await call(sourcePath), width, height);
      if (!(await focused())) return failure('window_not_focused');
      const data = await call('/screenshot');
      if ((await call('/wda/locked')) !== false) return failure('locked');
      if (!(await focused())) return failure('window_not_focused');
      if (typeof data !== 'string' || data.length > 4 * 1024 * 1024) {
        return failure('window_capture_unavailable');
      }
      // XCTest may return PNG despite a JPEG quality preference.
      const mimeType = data.startsWith('iVBORw0KGgo')
        ? 'image/png'
        : data.startsWith('/9j/')
          ? 'image/jpeg'
          : null;
      if (!mimeType) return failure('window_capture_unavailable');
      const latest = await screenSize();
      if (width !== latest.width || height !== latest.height) return failure('window_changed');
      signal?.throwIfAborted();
      observed = { ...current, width, height };
      return { ok: true, ...observed, tree, image: { mimeType, data } };
    }
    if (
      observed?.appId !== appId ||
      observed.windowId !== windowId ||
      observed.width !== width ||
      observed.height !== height
    ) {
      observed = undefined;
      return failure('observe_again');
    }
    signal?.throwIfAborted();
    if (type === 'click' || type === 'double_click' || type === 'long_press') {
      const { x, y } = action;
      if (x >= width || y >= height) return failure('point_out_of_bounds');
      if (type === 'long_press') {
        await call('/wda/touchAndHold', { x, y, duration: action.durationMs / 1000 });
      } else {
        await call(type === 'click' ? '/wda/tap' : '/wda/doubleTap', { x, y });
      }
    } else if (type === 'swipe' || type === 'drag') {
      const { fromX, fromY, toX, toY } = action;
      if (fromX >= width || fromY >= height || toX >= width || toY >= height) {
        return failure('point_out_of_bounds');
      }
      if (fromX === toX && fromY === toY) return failure('invalid_action');
      const start = { type: 'pointerMove', x: fromX, y: fromY, duration: 0 };
      const actions = [start, { type: 'pointerDown', button: 0 }];
      // WDA only advances the clock for a pause. Anchor the hold before XCTest interpolates the move.
      if (type === 'drag') actions.push({ ...start, duration: 600 });
      actions.push(
        { type: 'pointerMove', x: toX, y: toY, duration: action.durationMs },
        { type: 'pointerUp', button: 0 },
      );
      await call('/actions', {
        actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions }],
      });
    } else {
      let text = action.text;
      if (type === 'key') {
        text =
          keys.get(action.key.toLowerCase()) ??
          (/^[a-zA-Z0-9.,/;'+*=-]$/.test(action.key) ? action.key : null);
        if (!text) return failure('key_not_allowed');
      } else if (/\p{Cc}/u.test(text)) return failure('invalid_text');
      await call('/wda/keys', { value: [text] });
    }
    // After WDA acknowledges input, an app switch invalidates only the old frame.
    if (!(await focused())) observed = undefined;
    return { ok: true };
  };
}

export async function createSimulatorExecutor(config, apps, signal) {
  const runner = runnerSchema.parse(config);
  const { udid, port } = runner;
  const restriction = apps && z.array(z.object({ appId })).min(1).max(128).parse(apps);
  async function installed(signal) {
    const result = await run('/usr/bin/xcrun', ['simctl', 'listapps', udid], {
      signal,
      timeout: 5000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return decodeApps(result.stdout, signal);
  }
  const controller = new AbortController();
  const lifetime = AbortSignal.any([signal, controller.signal]);
  const startup = AbortSignal.any([lifetime, AbortSignal.timeout(30000)]);
  const list = await run('/usr/bin/xcrun', ['simctl', 'list', 'devices', udid, '-j'], {
    signal: startup,
    timeout: 10000,
  });
  const device = Object.values(JSON.parse(list.stdout).devices)
    .flat()
    .find((d) => d.udid === udid);
  if (
    device?.state !== 'Booted' ||
    !device.isAvailable ||
    !device.deviceTypeIdentifier.includes('.iPhone-')
  ) {
    throw new Error('dedicated_simulator_required');
  }
  await verifyRunner(runner, startup);
  const status = await wda(port, '/status', null, startup);
  if (!status.value.ready || status.sessionId || !status.value.ios?.simulatorVersion) {
    throw new Error('idle_simulator_runner_required');
  }
  // Bound XCTest's idle checks on animated screens. The plugin waits once at the end of a batch.
  const idleSeconds = 0.9;
  const session = await wda(
    port,
    '/session',
    {
      capabilities: {
        alwaysMatch: { disableAutomaticScreenshots: true, waitForIdleTimeout: idleSeconds },
      },
    },
    startup,
  );
  const sessionId = z.uuid().parse(session.value.sessionId);
  const base = '/session/' + sessionId;
  const call = async (path, data, signal) => {
    const result = await wda(port, base + path, data, signal);
    if (result.sessionId !== sessionId) throw new Error('wda_session_changed');
    return result.value;
  };
  let busy = false;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    controller.abort();
    const closing = AbortSignal.timeout(5000);
    await verifyRunner(runner, closing);
    await wda(port, base, null, closing, 'DELETE');
  }
  try {
    const act = simulatorActions(installed, call, restriction);
    await wda(
      port,
      base + '/appium/settings',
      { settings: { screenshotQuality: 2, animationCoolOffTimeout: idleSeconds } },
      startup,
    );
    return {
      async execute(action, cancellation) {
        if (action?.type === 'release') return act(action);
        if (busy || lifetime.aborted) return failure('executor_unavailable');
        busy = true;
        const operation = AbortSignal.any([lifetime, cancellation, AbortSignal.timeout(14000)]);
        try {
          await verifyRunner(runner, operation);
          const result = await act(action, operation);
          operation.throwIfAborted();
          return result;
        } catch (error) {
          if (cancellation.aborted) {
            await act({ type: 'release' });
            return { ...failure('cancelled'), outcome: 'unknown' };
          }
          // The request may have reached XCTest. Retire the executor without replaying it.
          controller.abort();
          throw error;
        } finally {
          busy = false;
        }
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
