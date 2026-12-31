import { codeColors, codeRuns } from '@hi-harness/client-sdk/code';
import { useDeferredValue, useEffect, useMemo, useState, type ComponentProps } from 'react';
import type { ExtraProps } from 'react-markdown';
import { useCopy, useTheme } from '../theme/index.js';

export function ChatPre({ node, children }: ComponentProps<'pre'> & ExtraProps) {
  const code = node?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code' || code.children.length !== 1)
    return <pre>{children}</pre>;
  const text = code.children[0];
  if (text?.type !== 'text') return <pre>{children}</pre>;
  const classes = code.properties.className;
  const language = Array.isArray(classes)
    ? classes
        .find((name): name is string => typeof name === 'string' && name.startsWith('language-'))
        ?.slice(9)
    : '';
  // mdast-util-to-hast appends a line break to every nonempty code node.
  return <ChatCode language={language ?? ''} code={text.value.replace(/\n$/, '')} />;
}

function ChatCode({ language, code }: { language: string; code: string }) {
  const t = useCopy();
  const { mode } = useTheme();
  const [wrap, setWrap] = useState(false);
  const [feedback, setFeedback] = useState<'copied' | 'failed'>();
  const deferred = useDeferredValue(code);
  const runs = useMemo(() => codeRuns(language, deferred), [language, deferred]);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(undefined), 1800);
    return () => clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setFeedback('copied');
    } catch {
      setFeedback('failed');
    }
  }

  return (
    <div className="chat-code" data-wrap={wrap}>
      <div className="chat-code-tools">
        <span>{language || t('代码', 'Code')}</span>
        <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          {t('自动换行', 'Wrap lines')}
        </button>
        <button type="button" onClick={() => void copy()} aria-live="polite">
          {feedback === 'copied'
            ? t('已复制', 'Copied')
            : feedback === 'failed'
              ? t('复制失败', 'Copy failed')
              : t('复制', 'Copy')}
        </button>
      </div>
      <pre>
        <code className={language ? 'language-' + language : undefined}>
          {deferred === code && runs
            ? runs.map((run, index) =>
                run.tone ? (
                  <span key={index} style={{ color: codeColors[mode][run.tone] }}>
                    {run.text}
                  </span>
                ) : (
                  run.text
                ),
              )
            : code}
        </code>
      </pre>
    </div>
  );
}
