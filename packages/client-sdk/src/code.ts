// A separate entry point keeps grammars out of clients that never render chat code.
import type { Emitter } from 'highlight.js';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

export const codeColors = {
  light: {
    keyword: '#7935a1',
    value: '#934607',
    string: '#156246',
    name: '#1658a1',
    comment: '#666059',
    deletion: '#a43032',
  },
  dark: {
    keyword: '#d1a4ff',
    value: '#ffbf84',
    string: '#8cd8af',
    name: '#8dc6ff',
    comment: '#afa89f',
    deletion: '#ff9e98',
  },
};

type Tone = keyof typeof codeColors.light;
export interface CodeRun {
  text: string;
  tone: Tone | undefined;
}

function tone(scope: string): Tone | undefined {
  switch (scope.split('.')[0]) {
    case 'keyword':
    case 'meta':
    case 'type':
    case 'selector-tag':
      return 'keyword';
    case 'number':
    case 'literal':
    case 'variable':
      return 'value';
    case 'string':
    case 'regexp':
    case 'addition':
      return 'string';
    case 'title':
    case 'name':
    case 'built_in':
    case 'attr':
    case 'attribute':
      return 'name';
    case 'comment':
    case 'doctag':
      return 'comment';
    case 'deletion':
      return 'deletion';
  }
}

// Use highlight.js's emitter hook to collect text directly. Neither renderer handles HTML.
class TextEmitter implements Emitter {
  readonly runs: CodeRun[] = [];
  private readonly stack: (Tone | undefined)[] = [];

  openNode(scope: string) {
    if (this.stack.length >= 64) throw new RangeError('Code nesting limit');
    this.stack.push(tone(scope) ?? this.stack.at(-1));
  }
  closeNode() {
    this.stack.pop();
  }
  startScope(scope: string) {
    this.openNode(scope);
  }
  endScope() {
    this.closeNode();
  }
  addText(text: string, color = this.stack.at(-1)) {
    if (!text) return;
    const last = this.runs.at(-1);
    if (last && last.tone === color) last.text += text;
    else {
      if (this.runs.length >= 384) throw new RangeError('Code span limit');
      this.runs.push({ text, tone: color });
    }
  }
  __addSublanguage(other: TextEmitter) {
    for (const run of other.runs) this.addText(run.text, run.tone);
  }
  finalize() {
    this.stack.length = 0;
  }
  toHTML() {
    return '';
  }
}

const grammars = {
  bash,
  csharp,
  css,
  diff,
  go,
  java,
  javascript,
  json,
  powershell,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
};
const highlighter = hljs.newInstance();
highlighter.configure({ __emitter: TextEmitter });
for (const [language, grammar] of Object.entries(grammars))
  highlighter.registerLanguage(language, grammar);
highlighter.registerAliases(['shell', 'zsh'], { languageName: 'bash' });

/** Undefined means render the original block as a single selectable text node. */
export function codeRuns(info: string, code: string): readonly CodeRun[] | undefined {
  if (!code || code.length > 12_000 || !info || info.length > 256) return;
  const language = info.trim().split(/\s+/, 1)[0]?.toLowerCase();
  if (!language || !highlighter.getLanguage(language)) return;
  try {
    const result = highlighter.highlight(code, { language, ignoreIllegals: true });
    const emitter = result._emitter;
    if (!(emitter instanceof TextEmitter) || !emitter.runs.some((run) => run.tone)) return;
    if (emitter.runs.map((run) => run.text).join('') === code) return emitter.runs;
  } catch {
    // Invalid or incomplete input must keep streaming as plain text.
  }
}
