import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatMessage, ConversationArtifact } from '@hi-harness/contracts';
import {
  ArtifactCards,
  ArtifactPreviewPanel,
  ArtifactPreviewContent,
  artifactsByMessage,
} from './artifact-cards.js';

const artifact: ConversationArtifact = {
  id: 'artifact',
  runId: 'run-1',
  type: 'doc',
  subtype: 'md',
  title: '项目周报',
  summary: '已完成的结果',
  path: '/workspace/report.md',
  createdAt: '2026-11-11T00:00:00Z',
};

test('speak replies carry their Run in source and keep artifacts below the final reply', () => {
  const query: ChatMessage = {
    id: 'query',
    role: 'user',
    text: 'Write a story',
    runId: artifact.runId!,
    createdAt: artifact.createdAt,
  };
  const reply: ChatMessage = {
    id: 'reply',
    role: 'assistant',
    text: 'Story ready',
    createdAt: artifact.createdAt,
    source: { kind: 'speak', conversationId: 'chat', runId: artifact.runId! },
  };
  const messages = [
    query,
    reply,
    { ...query, id: 'steer' },
    { ...reply, id: 'final' },
    { ...query, id: 'next-query', runId: 'next-run' },
  ];
  assert.deepEqual([...artifactsByMessage(messages, [artifact]).keys()], ['final']);
  // A report from another conversation must not borrow the source Run's artifacts.
  assert.equal(
    artifactsByMessage([{ ...reply, source: { ...reply.source!, kind: 'goal' } }], [artifact]).size,
    0,
  );
});

test('HTML previews isolate the document from the desktop host', () => {
  const html = renderToStaticMarkup(
    <ArtifactPreviewContent preview={{ kind: 'html', content: '<h1>Report</h1>' }} title="产物" />,
  );
  assert.match(html, /sandbox=""/);
  assert.match(html, /Content-Security-Policy/);
  assert.doesNotMatch(html, /allow-scripts|allow-same-origin/);
});

test('web previews never embed external pages and keep an original link', () => {
  const html = renderToStaticMarkup(
    <ArtifactPreviewPanel
      conversationId="chat"
      artifact={{ webUrl: 'https://example.com/', title: 'Example' }}
    />,
  );
  assert.doesNotMatch(html, /<iframe/);
  assert.match(html, /rel="noreferrer"/);
  assert.match(html, /href="https:\/\/example.com\/"/);
  assert.doesNotMatch(html, /allow-scripts|allow-same-origin/);
});

test('sidechat file actions keep their source in previews, nested Markdown and reply menus', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window,
    document,
    innerWidth: 1024,
    innerHeight: 720,
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
    },
  });
  const calls: unknown[] = [];
  window.webkit = {
    messageHandlers: {
      hh: {
        async postMessage(input: unknown) {
          calls.push(input);
          if ((input as { method: string }).method === 'inspectChatFile')
            return (input as { path: string }).path.endsWith('large.txt') ? 'reveal' : 'preview';
          return { kind: 'markdown', content: '[More](/project/more.md)' };
        },
      },
    },
  };
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  t.after(() => act(() => root.unmount()));
  await import('../../../host/chat-client.js');
  await import('../../../host/native-channels.js');
  const path = '/project/report.md';
  await act(async () => {
    root.render(
      <ArtifactPreviewPanel
        conversationId="sidechat"
        artifact={{ messageId: 'native:1', offset: 0, path, title: 'report.md' }}
      />,
    );
  });
  assert.equal(document.querySelectorAll('.preview-path button').length, 2);
  assert.ok(document.querySelector('.preview-path .markdown-file-copy'));
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button.markdown-file-link')!.click();
  });
  assert.deepEqual(calls.at(-1), {
    method: 'revealAuthorizedFile',
    identity: null,
    conversationId: 'sidechat',
    messageId: 'native:1',
    path,
  });

  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-file-path="/project/more.md"]')!.click();
  });
  assert.deepEqual(calls.at(-1), {
    method: 'revealAuthorizedFile',
    identity: null,
    conversationId: 'sidechat',
    messageId: 'native:1',
    path: '/project/more.md',
  });
  await act(async () => {
    root.render(<ArtifactPreviewPanel conversationId="sidechat" artifact={artifact} />);
  });
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-file-path="/project/more.md"]')!.click();
  });
  assert.deepEqual(calls.at(-1), {
    method: 'revealAuthorizedFile',
    identity: null,
    conversationId: 'sidechat',
    artifactId: artifact.id,
    path: '/project/more.md',
  });

  const { addPreviewTab } = await import('./artifact-cards.js');
  const first = { messageId: 'm', offset: 1, path: 'a.md', title: 'a.md' };
  const second = { ...first, offset: 2, path: 'b.md', title: 'b.md' };
  assert.deepEqual(addPreviewTab(addPreviewTab([first], second), { ...first }), [first, second]);
  const mode = document.querySelector<HTMLButtonElement>('.preview-mode')!;
  await act(async () => mode.click());
  assert.equal(document.querySelector('.artifact-text')?.textContent, '[More](/project/more.md)');
  await act(async () => mode.click());
  assert.ok(document.querySelector('[data-file-path="/project/more.md"]'));
  const { MessageMarkdown } = await import('../messages/message-markdown.js');
  for (const [url, modified] of [
    ['https://github.com/example/project/pull/42', false],
    ['https://www.github.com/example/project', false],
    ['https://github.com.example.org/page', false],
    ['https://example.org/page', false],
    ['https://example.org/page', true],
  ] as const) {
    let previewed = false;
    await act(async () =>
      root.render(
        <MessageMarkdown
          text={'[link](' + url + ')'}
          messageId="reply"
          conversationId="sidechat"
          onPreview={() => {
            previewed = true;
          }}
        />,
      ),
    );
    const link = document.querySelector('a')!;
    assert.equal(link.getAttribute('href'), url);
    const click = new window.Event('click', { bubbles: true, cancelable: true });
    await act(async () => {
      Object.assign(click, { ctrlKey: modified });
      link.dispatchEvent(click);
    });
    assert.equal(Boolean(click.defaultPrevented), !modified);
    assert.equal(previewed, !modified);
  }
  let opened = 0;
  for (const file of [
    '/Downloads/build.DMG',
    'preview-655-2130/',
    'samples.zip',
    'README',
    '/Downloads/',
    '/work/large.txt',
    '/work/report.md',
    '/work/year.PDF',
    '/work/plan.ppt',
    '/work/plan.pptx',
    'figures.xls',
    'figures.xlsx',
    '/work/draft.docx',
    '/work/draft.doc',
    '/work/bad.pdf.exe',
  ]) {
    const before = calls.length;
    await act(async () =>
      root.render(
        <MessageMarkdown
          text={'[link](' + file + ')'}
          conversationId="sidechat"
          messageId="reply"
          onPreview={() => {
            opened++;
          }}
        />,
      ),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.markdown-file-link')!.click(),
    );
    const actions = calls.slice(before).map((call) => (call as { method: string }).method);
    assert.deepEqual(
      actions,
      /[.](?:md|pdf|pptx?|xlsx?|docx?)$/i.test(file)
        ? ['inspectChatFile']
        : file.endsWith('large.txt')
          ? ['inspectChatFile', 'revealAuthorizedFile']
          : ['revealAuthorizedFile'],
    );
    assert.equal(document.querySelectorAll('button').length, 2);
    assert.ok(document.querySelector('button.markdown-file-copy'));
  }
  assert.equal(opened, 8);
  await act(async () =>
    root.render(
      <ArtifactCards
        conversationId="sidechat"
        artifacts={[{ ...artifact, path: '/Downloads/build.dmg' }]}
        onOpen={() => assert.fail('installer must not preview')}
      />,
    ),
  );
  await act(async () => document.querySelector<HTMLButtonElement>('.artifact-card-main')!.click());
  assert.deepEqual(calls.at(-1), {
    method: 'revealAuthorizedFile',
    identity: null,
    path: '/Downloads/build.dmg',
    conversationId: 'sidechat',
    artifactId: artifact.id,
  });
  await act(async () =>
    root.render(
      <MessageMarkdown text="[File](/project/report.md)" conversationId="sidechat" runId="run-1" />,
    ),
  );
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-file-path]')!.click();
  });
  assert.deepEqual(calls.at(-1), {
    method: 'revealAuthorizedFile',
    identity: null,
    conversationId: 'sidechat',
    runId: 'run-1',
    path,
  });
  const { FileMenuItems } = await import('./file-menu-items.js');
  const add = (path: string, source: unknown) => calls.push({ path, source });
  await act(async () =>
    root.render(
      <FileMenuItems
        path={path}
        conversationId="main"
        artifactId={artifact.id}
        onDismiss={() => {}}
        onError={() => assert.fail()}
        onAddFile={add}
      />,
    ),
  );
  assert.equal(document.querySelectorAll('[role=menuitem]').length, 3);
  await act(async () => {
    document.querySelectorAll<HTMLButtonElement>('button')[2]!.click();
  });
  assert.deepEqual(calls.at(-1), {
    path,
    source: { conversationId: 'main', artifactId: artifact.id },
  });
  const { QuotableMessage } = await import('../messages/message-quote.js');
  const message: ChatMessage = {
    id: 'native:1',
    role: 'assistant',
    text: '[Report](/project/report.md)',
    createdAt: artifact.createdAt,
  };
  const { UserMessage } = await import('../messages/message-reference-chips.js');
  const { attachmentMarkdown } = await import('../attachments.js');
  const attachmentId = '688EB6B5-B5FE-4DA7-B8F8-059093E78E32';
  const upload = '/workspace/.hh-attachments/' + attachmentId + '/report.md';
  const user: ChatMessage = {
    ...message,
    id: 'user-1',
    role: 'user',
    text: attachmentMarkdown({ path: upload, name: 'report.md', kind: 'file' }),
  };
  for (const [source, file, scope] of [
    [message, path, { conversationId: 'sidechat', messageId: message.id }],
    [user, upload, { attachmentId }],
  ] as const) {
    await act(async () => {
      root.render(
        <QuotableMessage
          conversationId="sidechat"
          message={source}
          enabled
          agentName="Assistant"
          onAddFile={add}
          onQuote={() => assert.fail()}
          onJump={() => assert.fail()}
        >
          {source.role === 'user' ? (
            <UserMessage message={source} sources={[]} onPreview={() => assert.fail()} />
          ) : (
            <button data-file-path={path}>Report</button>
          )}
        </QuotableMessage>,
      );
    });
    if (source.role === 'user') {
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-file-path]')!.click();
      });
      assert.deepEqual(calls.at(-1), {
        method: 'revealLocalFile',
        identity: null,
        path: upload,
        attachmentId,
      });
    }
    for (const [i, method] of ['openLocalFile', 'revealLocalFile', 'add'].entries()) {
      await act(async () => {
        document.querySelector('[data-file-path]')!.dispatchEvent(
          Object.assign(new window.Event('contextmenu', { bubbles: true }), {
            clientX: 80,
            clientY: 120,
          }),
        );
      });
      await act(async () => {
        document.querySelectorAll<HTMLButtonElement>('.message-context-menu button')[i]!.click();
      });
      if (method === 'add') {
        assert.deepEqual(calls.at(-1), { path: file, source: scope });
        continue;
      }
      assert.deepEqual(calls.at(-1), {
        method,
        identity: null,
        ...scope,
        path: file,
      });
    }
  }
});

test('refresh reads a replaced workspace image and updates the preview cache', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window,
    document,
    Event: window.Event,
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { rememberIdentity } = await import('../../../host/account-client.js');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  const filePath = '/project/plot.png';
  const image = { title: 'plot', image: { filePath } };
  let bytes = 'data:image/png;base64,AQ==';
  let reads = 0;
  let finishRead: ((src: string) => void) | undefined;
  window.webkit = {
    messageHandlers: {
      hh: {
        async postMessage(input: unknown) {
          assert.deepEqual(input, {
            method: 'readWorkspaceImage',
            path: filePath,
            identity: 'test',
          });
          reads++;
          if (reads === 3)
            return new Promise<string>((resolve) => {
              finishRead = resolve;
            });
          return bytes;
        },
      },
    },
  };
  rememberIdentity({ session: null, revision: 'test' });
  t.after(async () => {
    await act(() => root.unmount());
    rememberIdentity({ session: null, revision: null });
    delete window.webkit;
  });
  const show = () =>
    act(async () => root.render(<ArtifactPreviewPanel conversationId="c" artifact={image} />));
  const displayed = () => document.querySelector('.artifact-image')?.getAttribute('src');
  await show();
  assert.equal(displayed(), bytes);
  bytes = 'data:image/png;base64,Ag==';
  const refresh = () =>
    act(async () => document.querySelector<HTMLButtonElement>('header .icon-button')!.click());
  await refresh();
  assert.equal(displayed(), bytes);
  await act(async () => root.render(null));
  await show();
  assert.equal(displayed(), bytes);
  assert.equal(reads, 2);

  // A slower read must not overwrite a subsequent refresh or its cache entry.
  await refresh();
  assert.ok(finishRead);
  bytes = 'data:image/png;base64,Aw==';
  await refresh();
  assert.equal(displayed(), bytes);
  await act(async () => finishRead!('data:image/png;base64,AQ=='));
  await act(async () => root.render(null));
  await show();
  assert.equal(displayed(), bytes);
  assert.equal(reads, 4);
});

test('native preview opens scoped documents, releases the old view and ignores stale results', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  const calls: Record<string, unknown>[] = [];
  let schedule: FrameRequestCallback | undefined;
  Object.assign(globalThis, {
    window,
    document,
    innerWidth: 1000,
    innerHeight: 800,
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    MutationObserver: window.MutationObserver,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      schedule = cb;
      return 1;
    },
    cancelAnimationFrame: () => {
      schedule = undefined;
    },
  });
  Object.assign(window.HTMLElement.prototype, {
    getClientRects(this: HTMLElement) {
      return this.hidden ? [] : [{}];
    },
    getBoundingClientRect: () => ({ left: 400, top: 80, width: 600, height: 720 }),
  });
  window.webkit = {
    messageHandlers: {
      hh: {
        async postMessage(input: unknown) {
          const payload = input as Record<string, unknown>;
          calls.push(payload);
          if (payload.method !== 'chatPreview') throw new Error('unexpected runtime read');
          return null;
        },
      },
    },
  };
  const { createRoot } = await import('react-dom/client');
  const host = document.createElement('main');
  document.body.append(host);
  const root = createRoot(host);
  t.after(() => act(() => root.unmount()));
  const web = { webUrl: 'https://example.org/', title: 'site' };
  const toast = document.createElement('div');
  toast.setAttribute('role', 'alertdialog');
  toast.dataset.slot = 'toast';
  const region = document.createElement('div');
  region.dataset.slot = 'toast-region';
  toast.dataset.placement = 'bottom';
  Object.defineProperty(toast, 'offsetHeight', { value: 48 });
  region.getBoundingClientRect = () => ({ left: 320, right: 680, top: 784 }) as DOMRect;
  region.append(toast);
  document.body.append(region);
  await act(async () => root.render(<ArtifactPreviewPanel conversationId="c" artifact={web} />));
  const first = calls.at(-1)!;
  assert.equal(first.operation, 'open');
  assert.equal(first.url, web.webUrl);
  assert.ok(first.bounds && (first.bounds as DOMRect).height > 0);
  assert.ok(80 + (first.bounds as DOMRect).height * 800 <= 784 - 48);
  assert.equal(document.querySelector('iframe'), null);
  function report(previewId: unknown, status: string) {
    window.dispatchEvent(
      new window.CustomEvent('hh-preview', {
        detail: { previewId, status, host: 'new.example.org' },
      }),
    );
  }
  await act(async () => report(first.previewId, 'ready'));
  assert.match(document.querySelector('header')!.textContent!, /new[.]example[.]org/);
  assert.equal(calls.length, 1);
  await act(async () => region.remove());
  const full = { left: 0.4, top: 0.1, width: 0.6, height: 0.9 };
  assert.deepEqual(calls.at(-1)?.bounds, full);
  await act(async () => {
    document.body.append(region);
  });
  // A native view can hold focus while WebKit throttles animation frames.
  assert.deepEqual(calls.at(-1)?.bounds, first.bounds);
  const dialog = document.createElement('dialog');
  dialog.setAttribute('open', '');
  await act(async () => {
    document.body.append(dialog);
  });
  await act(async () => schedule?.(1));
  assert.equal(calls.at(-1)?.operation, 'layout');
  assert.equal(calls.at(-1)?.bounds, null);
  await act(async () => {
    dialog.hidden = true;
  });
  await act(async () => schedule?.(2));
  await act(async () => dialog.remove());
  assert.deepEqual(calls.at(-1)?.bounds, first.bounds);
  const alert = document.createElement('div');
  alert.setAttribute('role', 'alertdialog');
  await act(async () => {
    document.body.append(alert);
  });
  await act(async () => schedule?.(3));
  assert.equal(calls.at(-1)?.bounds, null);
  await act(async () => {
    alert.remove();
    region.remove();
  });
  await act(async () => schedule?.(4));
  assert.deepEqual(calls.at(-1)?.bounds, full);
  await act(async () =>
    root.render(
      <ArtifactPreviewPanel
        key="file"
        conversationId="c"
        artifact={{ ...artifact, path: 'report.xlsx' }}
      />,
    ),
  );
  const file = calls.at(-1)!;
  assert.equal(calls.at(-2)?.operation, 'close');
  assert.equal(calls.at(-2)?.previewId, first.previewId);
  assert.equal(file.operation, 'open');
  assert.equal(file.conversationId, 'c');
  assert.equal(file.artifactId, artifact.id);
  assert.equal(file.path, 'report.xlsx');
  assert.notEqual(first.previewId, file.previewId);
  await act(async () => report(first.previewId, 'failed'));
  assert.equal(calls.at(-1), file);
  await act(async () => report(file.previewId, 'failed'));
  assert.equal(calls.at(-1)?.operation, 'close');
  assert.match(document.querySelector('[role=status]')!.textContent!, /无法预览|Could not preview/);
  await act(async () => document.querySelector<HTMLButtonElement>('header .icon-button')!.click());
  assert.equal(calls.at(-1)?.operation, 'open');
  assert.notEqual(calls.at(-1)?.previewId, file.previewId);
  await act(async () =>
    root.render(
      <ArtifactPreviewPanel
        key="invalid"
        conversationId="c"
        artifact={{ ...web, webUrl: 'https://name:password@example.org/' }}
      />,
    ),
  );
  assert.equal(calls.at(-1)?.operation, 'close');
  assert.equal(document.querySelector('a'), null);

  // Installed Windows sends the same target over the WebView2 transport.
  delete window.webkit;
  const bridge = Object.assign(new window.EventTarget(), {
    postMessage(value: unknown) {
      const request = value as { action: string; value: string; id: string };
      assert.equal(request.action, 'chatPreview');
      calls.push(JSON.parse(request.value));
      bridge.dispatchEvent(
        Object.assign(new window.Event('message'), { data: { id: request.id, value: null } }),
      );
    },
  });
  window.__hhWindowsHost = true;
  window.__hhInstalledWindows = true;
  window.chrome = { webview: bridge };
  try {
    const attachment = {
      title: 'plan.pptx',
      path: 'C:/workspace/plan.pptx',
      attachmentId: 'upload',
    };
    await act(async () =>
      root.render(
        <ArtifactPreviewPanel key="attachment" conversationId="c" artifact={attachment} />,
      ),
    );
    const opened = calls.at(-1)!;
    assert.equal(opened.operation, 'open');
    assert.equal(opened.path, attachment.path);
    assert.equal(opened.attachmentId, 'upload');
    assert.ok(!('conversationId' in opened));
    await act(async () => {
      bridge.dispatchEvent(
        Object.assign(new window.Event('message'), {
          data: { previewId: opened.previewId, status: 'ready' },
        }),
      );
    });
    assert.equal(document.querySelector('[role=status]')!.textContent, '');
    await act(async () => root.render(null));
    assert.equal(calls.at(-1)?.operation, 'close');
    assert.equal(calls.at(-1)?.previewId, opened.previewId);
  } finally {
    delete window.__hhWindowsHost;
    delete window.__hhInstalledWindows;
    delete window.chrome;
  }
});

test('one pane switches tabs, closes neighbours and restores chat on close all', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window,
    document,
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  delete window.webkit;
  const { createRoot } = await import('react-dom/client');
  const { PreviewPane } = await import('./preview-pane.js');
  const { useState } = await import('react');
  const tabs = ['one', 'two', 'three'].map((title) => ({
    title,
    webUrl: 'https://example.org/' + title,
  }));
  const root = createRoot(document.body);
  t.after(() => act(() => root.unmount()));
  function Scene() {
    const [selection, setSelection] = useState<
      import('./preview-pane.js').PreviewSelection | undefined
    >({ tabs, artifact: tabs[0]!, conversationId: 'c' });
    return (
      <div className="app-main">
        <div className="chat-view">
          {selection && (
            <PreviewPane
              selection={selection}
              onChange={setSelection}
              onClose={() => setSelection(undefined)}
            />
          )}
        </div>
      </div>
    );
  }
  await act(async () => root.render(<Scene />));
  const buttons = () => document.querySelectorAll<HTMLButtonElement>('[role=tab]');
  const active = () => document.querySelector('[aria-selected=true]')?.textContent;
  assert.equal(buttons().length, 3);
  await act(async () => buttons()[1]!.click());
  assert.equal(active(), 'two');
  assert.equal(document.querySelector('[role=tabpanel] a')?.getAttribute('href'), tabs[1]!.webUrl);
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('.preview-tab[data-active=true] .icon-button')!
      .click(),
  );
  assert.equal(active(), 'three');
  assert.equal(buttons().length, 2);
  const key = Object.assign(new window.Event('keydown', { bubbles: true, cancelable: true }), {
    key: 'ArrowLeft',
  });
  await act(async () => {
    buttons()[1]!.dispatchEvent(key);
  });
  assert.equal(active(), 'one');
  await act(async () => document.querySelector<HTMLButtonElement>('.preview-expand')!.click());
  assert.equal(document.querySelector('aside')?.dataset.expanded, 'true');
  await act(async () => document.querySelector<HTMLButtonElement>('.preview-close-all')!.click());
  assert.equal(document.querySelector('aside'), null);
  assert.ok(document.querySelector('.chat-view'));
});
