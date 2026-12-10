import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractAttachmentLinks } from '@hh/contracts/chat-attachment';
import { canonicalWorkspaceRoot, readWorkspaceBytes, resolveWorkspaceFile } from '@hh/fs';
import type { HarnessInfo, PromptInputBlock } from '@hh/harness-adapter';

const maxImageBytes = 20 * 1024 * 1024;
const mimeTypes: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.js': 'text/javascript',
  '.jsx': 'text/javascript',
};

function guessMimeType(name: string): string | undefined {
  return mimeTypes[extname(name).toLowerCase()];
}

async function resolveAttachmentLocation(
  workspace: string | undefined,
  candidatePath: string,
): Promise<{ root: string; relativePath: string; resolved: string } | undefined> {
  if (!workspace || !isAbsolute(candidatePath)) return undefined;
  try {
    const root = await canonicalWorkspaceRoot(join(workspace, '.hh-attachments'));
    const normalized = resolve(candidatePath);
    const marker = '/.hh-attachments/';
    const pos = normalized.replaceAll('\\', '/').indexOf(marker);
    const relativeCandidate =
      pos >= 0
        ? normalized.replaceAll('\\', '/').slice(pos + marker.length)
        : relative(root, normalized);
    if (!relativeCandidate || relativeCandidate.startsWith('..') || isAbsolute(relativeCandidate))
      return undefined;
    const resolved = await resolveWorkspaceFile(root, relativeCandidate);
    return { root, relativePath: relativeCandidate, resolved };
  } catch {
    return undefined;
  }
}

export type PreparedPromptInput =
  | { kind: 'plain' }
  | { kind: 'blocks'; blocks: PromptInputBlock[] }
  | { kind: 'rejected'; failureReason: 'image_input_unsupported' };

export async function preparePromptInput(
  instruction: string,
  attachmentWorkspace: string | undefined,
  capabilities: HarnessInfo['capabilities'],
): Promise<PreparedPromptInput> {
  if (!capabilities.resourceLinks && !capabilities.imageInput) return { kind: 'plain' };
  const extracted = extractAttachmentLinks(instruction);
  if (!extracted.attachments.length) return { kind: 'plain' };
  const blocks: PromptInputBlock[] = [];
  if (extracted.text) blocks.push({ type: 'text', text: extracted.text });
  for (const attachment of extracted.attachments) {
    const location = await resolveAttachmentLocation(attachmentWorkspace, attachment.path);
    if (attachment.kind === 'image') {
      if (!capabilities.imageInput || !location) {
        return { kind: 'rejected', failureReason: 'image_input_unsupported' };
      }
      const mimeType = guessMimeType(attachment.name);
      if (!mimeType || !mimeType.startsWith('image/')) {
        return { kind: 'rejected', failureReason: 'image_input_unsupported' };
      }
      let bytes: Uint8Array;
      try {
        bytes = await readWorkspaceBytes(location.root, location.relativePath, maxImageBytes);
      } catch {
        return { kind: 'rejected', failureReason: 'image_input_unsupported' };
      }
      blocks.push({
        type: 'image',
        data: Buffer.from(bytes).toString('base64'),
        mimeType,
        uri: pathToFileURL(location.resolved).href,
      });
      continue;
    }
    const target =
      location?.resolved ?? (isAbsolute(attachment.path) ? attachment.path : undefined);
    if (!target) continue;
    const mimeType = guessMimeType(attachment.name);
    blocks.push({
      type: 'resource_link',
      uri: pathToFileURL(target).href,
      name: attachment.name,
      ...(mimeType ? { mimeType } : {}),
    });
  }
  return blocks.length ? { kind: 'blocks', blocks } : { kind: 'plain' };
}
