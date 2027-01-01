import { useLayoutEffect, useRef, type ReactNode } from 'react';

function hasMultipleLines(element: Element) {
  const range = element.ownerDocument.createRange();
  let firstLine: DOMRect | undefined;
  // 正文是直接文本节点。附件及引用按钮独立渲染，不把它们的标签算进正文行数。
  for (const node of element.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      if (!firstLine) firstLine = rect;
      else if (Math.min(firstLine.bottom, rect.bottom) <= Math.max(firstLine.top, rect.top))
        return true;
    }
  }
  return false;
}

let textObserver: ResizeObserver | undefined;

export function UserMessageText({ text, children = text }: { text: string; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // The observer delivers the initial size before paint. Read the whole page before
    // changing any bubble styles so each text range uses the same layout.
    textObserver ??= new ResizeObserver((entries) => {
      const multiline = entries.map(({ target }) => hasMultipleLines(target));
      entries.forEach(({ target }, index) =>
        target.toggleAttribute('data-multiline', multiline[index]),
      );
    });
    const observer = textObserver;
    observer.observe(element);
    return () => observer.unobserve(element);
  }, [text]);
  return (
    <div className="user-message-text" ref={ref}>
      {children}
    </div>
  );
}
