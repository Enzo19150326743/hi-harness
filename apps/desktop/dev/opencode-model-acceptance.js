import { client } from '../src/renderer/host/chat-client.js';

const profileId = 'fixture-opencode';
const mimo = {
  id: 'mimo-v2.6-flash-free',
  name: 'MiMo-V2.6-Flash Free',
  provider: 'opencode',
  source: 'native',
};
const reasoning = {
  id: 'reasoner',
  name: 'Reasoner',
  provider: 'opencode',
  source: 'native',
  reasoningEfforts: ['default', 'high'],
  defaultReasoningEffort: 'default',
};
let selection;
let busy = false;
export function configureOpenCodeChat() {
  let chat = {
    conversationId: 'fixture-open',
    kind: 'opencode',
    profileId,
    purpose: 'main',
    model: { id: mimo.id, provider: mimo.provider, reasoningEffort: 'default' },
    permission: 'ask',
    messages: [],
    events: [],
    runs: [],
    status: 'succeeded',
    canSend: true,
  };
  Object.assign(client, {
    profiles: async () => [{ profileId, kind: 'opencode', availability: 'ready' }],
    models: async () => [mimo, reasoning],
    watch: () => ({ close() {}, refresh() {} }),
    get: async () => chat,
    selectRuntime: async (id, input) => {
      if (id !== chat.conversationId || input.profileId !== profileId)
        throw Error('Incorrect conversation');
      if (busy) throw Error('model_switch_busy');
      selection = input.model;
      return (chat = { ...chat, model: selection });
    },
  });
  return chat;
}
export async function verifyOpenCodeModelPicker(waitFor, changeLanguage) {
  const picker = () =>
    document.querySelector('.composer-model .model-picker-trigger:not(:disabled)');
  const choice = (name) =>
    Array.from(document.querySelectorAll('.model-picker-choice')).find((el) =>
      el.textContent.includes(name),
    );
  const levels = () => [...document.querySelectorAll('.model-picker-levels button:not(:disabled)')];
  const ensureOpen = async () => {
    if (!document.querySelector('.model-picker-panel')) (await waitFor(picker)).click();
  };
  (await waitFor(() => picker()?.textContent.includes(mimo.name) && picker())).click();
  const reasoner = await waitFor(() => choice(reasoning.name));
  if (choice(mimo.name)?.getAttribute('aria-pressed') !== 'true' || levels().length)
    throw Error('MiMo displayed an unsupported effort');
  reasoner.click();
  (await waitFor(() => levels().find((level) => level.textContent.trim() === '高'))).click();
  await waitFor(() => selection?.id === reasoning.id && selection.reasoningEffort === 'high');
  busy = true;
  await ensureOpen();
  (await waitFor(() => choice(mimo.name))).click();
  await waitFor(() => document.body.innerText.includes('请等当前回合结束后再切换模型。'));
  await waitFor(() => picker()?.textContent.includes(reasoning.name));
  await changeLanguage('en');
  await waitFor(() =>
    document.body.innerText.includes(
      'Wait for the current turn to finish before switching models.',
    ),
  );
  busy = false;
  await ensureOpen();
  await waitFor(() =>
    levels().some(
      (level) =>
        level.textContent.trim() === 'High' && level.getAttribute('aria-pressed') === 'true',
    ),
  );
  (await waitFor(() => choice(mimo.name))).click();
  await waitFor(() => selection?.id === mimo.id && picker().textContent.includes(mimo.name));
  if (Object.hasOwn(selection, 'reasoningEffort')) throw Error('Picker sent an unsupported effort');
}
