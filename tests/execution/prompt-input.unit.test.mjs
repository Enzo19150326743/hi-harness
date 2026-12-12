import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { attachmentMarkdown } from '../../packages/contracts/dist/chat-attachment.js';
import { preparePromptInput } from '../../packages/execution/dist/prompt-input.js';

test('preparePromptInput gates image resource links on imageResourceLinks capability', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'hh-prompt-input-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const attachmentDir = join(workspace, '.hh-attachments', 'a1');
  await mkdir(attachmentDir, { recursive: true });
  const pngFile = join(attachmentDir, 'shot.png');
  await writeFile(pngFile, Buffer.from('89504e470d0a1a0a', 'hex'));

  const instruction =
    'Check image\n\n' + attachmentMarkdown({ path: pngFile, name: 'shot.png', kind: 'image' });

  const baseInfo = {
    name: 'custom-acp',
    version: '1.0',
    availability: 'ready',
    capabilities: {
      events: true,
      interrupt: true,
      steer: false,
      nativeApprovals: 'run',
      tools: true,
      systemPrompt: true,
      resume: true,
      resourceLinks: true,
      imageInput: false,
      imageResourceLinks: false,
    },
  };

  const rejected = await preparePromptInput(instruction, workspace, baseInfo);
  assert.deepEqual(rejected, { kind: 'rejected', failureReason: 'image_input_unsupported' });

  const accepted = await preparePromptInput(instruction, workspace, {
    ...baseInfo,
    capabilities: { ...baseInfo.capabilities, imageResourceLinks: true },
  });
  assert.equal(accepted.kind, 'blocks');
  assert.equal(accepted.blocks[1]?.type, 'resource_link');
  assert.equal(accepted.blocks[1]?.mimeType, 'image/png');
});
