import path from 'node:path';
import {
  ApplicationError,
  type ArtifactPreview,
  type ConversationArtifactInput,
} from '@hi-harness/contracts';
import { canonicalWorkspaceRoot, readWorkspaceBytes, WorkspaceReadError } from '@hi-harness/fs';
import type { PresentArtifactsInput } from '@hi-harness/tools';

const extensions: Record<string, ConversationArtifactInput['type']> = {
  md: 'doc',
  txt: 'doc',
  pdf: 'doc',
  docx: 'doc',
  csv: 'sheet',
  tsv: 'sheet',
  xlsx: 'sheet',
  xls: 'sheet',
  html: 'webpage',
  htm: 'webpage',
  js: 'code',
  ts: 'code',
  tsx: 'code',
  jsx: 'code',
  py: 'code',
  sql: 'code',
  sh: 'code',
  wav: 'audio',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
  svg: 'image',
};

export function artifactItems(input: PresentArtifactsInput): ConversationArtifactInput[] {
  return input.artifacts.map(({ ref, type, title, description }) => {
    const base = { type, title, summary: description };
    if (type === 'app') return { ...base, appCode: ref, subtype: 'miniapp' };
    let url: URL | undefined;
    if (!path.isAbsolute(ref)) {
      try {
        url = new URL(ref);
      } catch {
        throw new ApplicationError('invalid_request', 'ref 必须是绝对文件路径或 HTTP(S) 链接');
      }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        throw new ApplicationError('invalid_request', '仅支持不带凭据的 HTTP(S) 链接');
    } else if (ref.startsWith('//') || /[\u0000-\u001f\u007f]/.test(ref)) {
      throw new ApplicationError('invalid_request', '无效的文件路径');
    }
    const subtype = path
      .extname(url?.pathname ?? ref)
      .slice(1)
      .toLowerCase();
    return {
      ...base,
      type: extensions[subtype] ?? type,
      subtype,
      ...(url ? { url: url.href } : { path: path.resolve(ref) }),
    };
  });
}

const images: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};
const textExtensions = new Set([
  'txt',
  'csv',
  'tsv',
  'json',
  'yaml',
  'yml',
  'xml',
  'log',
  'sql',
  'py',
  'js',
  'ts',
  'jsx',
  'tsx',
  'sh',
  'css',
  'go',
  'rs',
  'java',
  'c',
  'h',
  'cpp',
]);

export async function previewArtifactFile(
  root: string,
  filename: string,
  generatedImages?: { codexHome: string; historyHome?: string; threadId: string },
): Promise<ArtifactPreview> {
  const subtype = path.extname(filename).slice(1).toLowerCase();
  const kind =
    subtype === 'wav'
      ? 'audio'
      : images[subtype]
        ? 'image'
        : ['md', 'markdown'].includes(subtype)
          ? 'markdown'
          : ['html', 'htm'].includes(subtype)
            ? 'html'
            : textExtensions.has(subtype)
              ? 'text'
              : undefined;
  if (!kind) return { kind: 'unavailable', reason: '此格式暂不支持内嵌预览，可从原文件打开。' };
  try {
    let relative = path.relative(root, filename);
    if (
      kind === 'image' &&
      relative.startsWith('..' + path.sep) &&
      generatedImages &&
      /^[a-f0-9-]{36}$/i.test(generatedImages.threadId)
    ) {
      const folder = path.join('generated_images', generatedImages.threadId);
      for (const origin of new Set([generatedImages.codexHome, generatedImages.historyHome])) {
        if (!origin) continue;
        // Only a direct child of this native thread's output folder is eligible.
        const canonical = await canonicalWorkspaceRoot(origin).catch((e: unknown) => {
          if (e instanceof WorkspaceReadError && e.code === 'not_found') return undefined;
          throw e;
        });
        if (!canonical) continue;
        if (
          [origin, canonical].some(
            (home) => path.relative(path.join(home, folder), filename) === path.basename(filename),
          )
        ) {
          root = canonical;
          relative = path.join(folder, path.basename(filename));
          break;
        }
      }
    }
    const bytes = await readWorkspaceBytes(
      root,
      relative,
      kind === 'audio' || kind === 'image' ? 16 * 1024 * 1024 : 1024 * 1024,
    );
    if (kind === 'audio')
      return { kind, mimeType: 'audio/wav', base64: Buffer.from(bytes).toString('base64') };
    if (kind === 'image')
      return {
        kind,
        mimeType: images[subtype]!,
        base64: Buffer.from(bytes).toString('base64'),
      };
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return { kind: 'unavailable', reason: '此文件不是 UTF-8 文本。' };
    }
    return { kind, content };
  } catch (error) {
    if (!(error instanceof WorkspaceReadError)) throw error;
    const reasons = {
      not_found: '原文件已不存在。',
      too_large: '文件超过预览大小限制。',
      invalid_path: '文件不在已授权工作目录内，或不是普通文件。',
      invalid_utf8: '此文件不是 UTF-8 文本。',
    };
    return { kind: 'unavailable', reason: reasons[error.code] };
  }
}
