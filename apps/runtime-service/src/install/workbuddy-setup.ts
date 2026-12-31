import { homedir, hostname } from 'node:os';
import type { NativeCliActionResult, NativeCliSetupStatus } from '@hi-harness/contracts';
import { withPrivateTempDirectory } from '@hi-harness/fs';
import { createHarness } from '@hi-harness/harness-adapter';
import { installEnvironment } from './environment.js';
import { acpEntryIdentity } from './harness-tools.js';

export function workBuddyEnvironment(overrides?: NodeJS.ProcessEnv) {
  return { ...installEnvironment(homedir()), ...overrides };
}

type Entry = { command: string; args: string[]; version: string };
type Action = {
  key: string;
  controller: AbortController;
  done: Promise<void>;
  link: Promise<string> | undefined;
};

async function checkModels(entry: Entry, signal: AbortSignal, onUrl?: (url: string) => void) {
  return withPrivateTempDirectory(async (cwd) => {
    signal.throwIfAborted();
    const harness = createHarness('workbuddy', {
      cwd,
      env: workBuddyEnvironment(),
      command: entry.command,
      commandArgs: entry.args,
      cliVersion: entry.version,
      ...(onUrl ? { login: { signal, onUrl } } : { probeSignal: signal }),
    });
    try {
      return (await harness.listModels()).length > 0;
    } finally {
      await harness.dispose();
    }
  });
}

export function createWorkBuddySetupManager(options: {
  localRuntime: boolean;
  discover(): Promise<Entry | undefined>;
  invalidate(): Promise<void>;
}) {
  let active: Action | undefined;
  let verified: { key: string; ready: boolean; expires: number } | undefined;
  let disposed = false;

  async function current() {
    const entry = await options.discover();
    if (!entry) return;
    // Only the launcher and the entry script are files. Other arguments can
    // include the working directory, whose timestamp changes during sign-in.
    const key = JSON.stringify([
      await acpEntryIdentity({ ...entry, args: entry.args.slice(0, 1) }),
      entry.args.slice(1),
    ]);
    return { entry, key };
  }
  function setup(key?: string): NativeCliSetupStatus {
    return {
      kind: 'workbuddy',
      installed: !!key,
      actionPending: !!active?.link && active.key === key,
      modelReady: !!key && verified?.key === key && verified.ready,
      canManage: options.localRuntime,
      localRuntime: options.localRuntime,
      host: hostname(),
      user: process.env.USER ?? '',
    };
  }
  function check(entry: Entry, key: string, interactive: boolean): Action {
    verified = undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = setTimeout(() => controller.abort(), interactive ? 300000 : 60000);
    let onUrl: ((value: string) => void) | undefined;
    const link = interactive
      ? new Promise<string>((resolve) => {
          onUrl = resolve;
        })
      : undefined;
    const done = checkModels(entry, signal, onUrl)
      .then(async (ready) => {
        if (signal.aborted) return;
        const latest = await current();
        if (signal.aborted || latest?.key !== key) return;
        if (interactive && ready) await options.invalidate();
        if (!signal.aborted) verified = { key, ready, expires: Date.now() + 30000 };
      })
      .catch(() => {
        if (!signal.aborted) verified = { key, ready: false, expires: Date.now() + 30000 };
      })
      .finally(() => {
        clearTimeout(timeout);
        if (active?.controller === controller) active = undefined;
      });
    active = { key, controller, link, done };
    return active;
  }
  async function status(): Promise<NativeCliSetupStatus> {
    const selected = await current();
    if (active && active.key !== selected?.key) {
      await stop();
      return status();
    }
    if (verified?.key !== selected?.key) verified = undefined;
    if (!selected || !options.localRuntime || active?.link || disposed) return setup(selected?.key);
    const { key, entry } = selected;
    // Reading existing credentials after restart must never initiate login.
    if (verified && verified.expires > Date.now()) return setup(key);
    await (active ?? check(entry, key, false)).done;
    return setup((await current())?.key);
  }
  async function start(): Promise<NativeCliActionResult> {
    const selected = await current();
    if (disposed || !options.localRuntime || !selected)
      return { status: 'failed', setup: setup(selected?.key) };
    if (active && (active.key !== selected.key || !active.link)) {
      await stop();
      return start();
    }
    const { key, entry } = selected;
    const action = active ?? check(entry, key, true);
    const authorizationUrl = await Promise.race([action.link, action.done]);
    const latest = await current();
    const state = setup(latest?.key);
    if (action.controller.signal.aborted || latest?.key !== key) {
      if (active === action) await stop();
      return { status: 'cancelled', setup: state };
    }
    if (authorizationUrl) return { status: 'started', setup: state, authorizationUrl };
    return { status: state.modelReady ? 'completed' : 'failed', setup: state };
  }
  async function stop() {
    const action = active;
    action?.controller.abort();
    await action?.done;
  }
  return {
    start,
    status,
    async cancel(): Promise<NativeCliActionResult> {
      await stop();
      return { status: 'cancelled', setup: setup((await current())?.key) };
    },
    async dispose() {
      disposed = true;
      await stop();
    },
  };
}
