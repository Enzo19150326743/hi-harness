export type MediaKind = 'image' | 'asr' | 'tts';

export interface MediaService {
  name: string;
  url: string;
  kinds: readonly MediaKind[];
}
const services: readonly MediaService[] = [
  { name: 'OpenAI', url: 'https://api.openai.com/v1', kinds: ['image', 'asr', 'tts'] },
  {
    name: '阿里云百炼 · Bailian',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    kinds: ['image'],
  },
  { name: '豆包语音 · Doubao', url: 'https://openspeech.bytedance.com/api/v3', kinds: ['asr'] },
  { name: '豆包语音 · Doubao', url: 'https://voice.cn-beijing.volces.com/api/v3', kinds: ['tts'] },
  { name: '阿里云语音 · Bailian', url: 'https://dashscope.aliyuncs.com', kinds: ['asr', 'tts'] },
  {
    name: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    kinds: ['image'],
  },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', kinds: ['image'] },
  { name: 'xAI', url: 'https://api.x.ai/v1', kinds: ['image'] },
  {
    name: '硅基流动 · SiliconFlow',
    url: 'https://api.siliconflow.cn/v1',
    kinds: ['image', 'asr', 'tts'],
  },
  {
    name: '火山方舟 · Volcengine',
    url: 'https://ark.cn-beijing.volces.com/api/v3',
    kinds: ['image'],
  },
  { name: '智谱 · Zhipu', url: 'https://open.bigmodel.cn/api/paas/v4', kinds: ['image'] },
  { name: 'Groq', url: 'https://api.groq.com/openai/v1', kinds: ['asr'] },
];
/** Additional presets are scoped to the calling plugin; built-ins remain unchanged. */
export function mediaServices(kind: MediaKind, additional: readonly MediaService[] = []) {
  const presets = new Map<string, MediaService>();
  for (const service of [...services, ...additional]) {
    if (service.kinds.includes(kind)) {
      const url = service.url.replace(/\/+$/, '');
      presets.set(url, { ...service, url });
    }
  }
  return [...presets.values()];
}
